// The built app (`npm run build` first) against a small stand-in for Supabase: where each portal's sign-in ends, and what
// the new admin app is given. No network, no key.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { after, before, test } from "node:test";

const AUTH = "https://auth.test";
const ADMIN = "https://admin.test";
const CLIENT = "https://client.test";
const V2 = "https://admin-v2.test";
const STATE = "abcdefghijklmnop_-123";
const ADMIN_COOKIE = "sb-hypreneur-admin-auth-token";
const CLIENT_COOKIE = "sb-hypreneur-client-auth-token";

const b64 = v => Buffer.from(JSON.stringify(v)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 3600;
const ACCESS = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "u1", exp })}.c2ln`;
const user = { id: "u1", aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const session = { access_token: ACCESS, refresh_token: "the-refresh-token", token_type: "bearer", expires_in: 3600, expires_at: exp, user };
const cookie = name => `${name}=base64-${b64(session)}`;

let portals = ["admin"];
let resolver = 200;
let emailRedirect = null;
let supabase;
const apps = [];

const startApp = async (port, env) => {
	const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port), "-H", "127.0.0.1"], {
		env: {
			...process.env,
			SUPABASE_URL: `http://127.0.0.1:${supabase.address().port}`,
			SUPABASE_ANON_KEY: "test",
			AUTH_COOKIE_DOMAIN: ".test",
			...env,
		},
		stdio: "ignore",
	});
	apps.push(child);
	const base = `http://127.0.0.1:${port}`;
	for (let i = 0; i < 100; i++) {
		try {
			await fetch(`${base}/login`);
			return base;
		} catch {
			await new Promise(r => setTimeout(r, 100));
		}
	}
	throw new Error("the app did not start: run `npm run build` first");
};

let on;
let off;
before(async () => {
	supabase = createServer((req, res) => {
		const url = new URL(req.url, "http://x");
		const send = (status, body) => {
			res.writeHead(status, { "content-type": "application/json" });
			res.end(JSON.stringify(body));
		};
		if (url.pathname.endsWith("/rpc/auth_resolve_portal")) {
			return resolver === 200
				? send(200, [{ user_id: "u1", portals, default_portal: portals[0] ?? null }])
				: send(resolver, { message: "no" });
		}
		if (url.pathname.endsWith("/otp")) {
			emailRedirect = url.searchParams.get("redirect_to");
			return send(200, {});
		}
		if (url.pathname.endsWith("/user")) return send(200, user);
		return send(200, session); // token, verify
	});
	await new Promise(r => supabase.listen(0, "127.0.0.1", r));
	const port = 4400 + Math.floor(Math.random() * 400);
	[on, off] = await Promise.all([
		startApp(port, { ADMIN_V2_APP_URL: `${V2}/` }),
		startApp(port + 1, { ADMIN_V2_APP_URL: "" }),
	]);
});
after(() => {
	for (const app of apps) app.kill();
	supabase.close();
});

const get = async (base, path, cookies = "") => {
	const res = await fetch(base + path, { redirect: "manual", headers: { cookie: cookies } });
	return { to: res.headers.get("location"), headers: res.headers, set: res.headers.getSetCookie().join("\n") };
};
const post = async (base, path, fields) => {
	const res = await fetch(base + path, { method: "POST", redirect: "manual", body: new URLSearchParams(fields) });
	return { to: res.headers.get("location"), set: res.headers.getSetCookie().join("\n") };
};
const handoff = `/api/portal-handoff/admin-v2?state=${STATE}&from=${encodeURIComponent(V2)}`;

test("someone signed in to the normal admin gets an access token for the new app, never the refresh token", async () => {
	portals = ["admin"];
	const r = await get(on, handoff, cookie(ADMIN_COOKIE));
	const to = new URL(r.to);
	assert.equal(to.origin + to.pathname + to.search, `${V2}/auth/finalize`);
	assert.deepEqual(Object.fromEntries(new URLSearchParams(to.hash.slice(1))), { handoff: ACCESS, state: STATE });
	assert.ok(!r.to.includes(session.refresh_token));
	assert.equal(r.headers.get("cache-control"), "no-store");
	assert.equal(r.headers.get("referrer-policy"), "no-referrer");
});

test("nobody signed in, or only as a client: the sign-in page, for the new app", async () => {
	portals = ["admin"];
	assert.equal((await get(on, handoff)).to, `${AUTH}/login?portal=admin-v2`);
	assert.equal((await get(on, handoff, cookie(CLIENT_COOKIE))).to, `${AUTH}/login?portal=admin-v2`);
});

test("someone without the admin portal gets nothing", async () => {
	portals = ["client"];
	assert.equal((await get(on, handoff, cookie(ADMIN_COOKIE))).to, `${AUTH}/access-denied`);
});

test("when access can't be checked, nothing is given", async () => {
	resolver = 500;
	const r = await get(on, handoff, cookie(ADMIN_COOKIE));
	resolver = 200;
	assert.ok(r.to.startsWith(`${AUTH}/login?portal=admin-v2&error=`));
	assert.ok(!r.to.includes(ACCESS));
});

test("without a proper state or from another address no token is given, and an address in the request is ignored", async () => {
	portals = ["admin"];
	for (const q of ["", `?from=${V2}`, `?from=${V2}&state=short`, `?from=${V2}&state=%3Cscript%3Eaaaaaaaaaaaaaaaa`, `?state=${STATE}`, `?state=${STATE}&from=https://other.test`]) {
		assert.equal((await get(on, `/api/portal-handoff/admin-v2${q}`, cookie(ADMIN_COOKIE))).to, `${V2}/`);
	}
	const r = await get(on, `${handoff}&redirect_to=https://evil.test&next=https://evil.test`, cookie(ADMIN_COOKIE));
	assert.equal(new URL(r.to).origin, V2);
});

test("a password sign-in for the new app writes the normal admin cookie and goes back to the new app", async () => {
	portals = ["admin"];
	const r = await post(on, "/api/auth/login", { email: "a@example.test", password: "x", portal: "admin-v2" });
	assert.equal(r.to, `${V2}/`);
	assert.ok(r.set.includes(`${ADMIN_COOKIE}=`));
});

test("a sign-in link for the new app does the same", async () => {
	portals = ["admin"];
	await post(on, "/api/auth/magic-link", { email: "a@example.test", portal: "admin-v2" });
	assert.equal(emailRedirect, `${AUTH}/?portal=admin-v2`);
	const r = await get(on, `/auth/confirm?token_hash=h&type=magiclink&redirect_to=${encodeURIComponent(emailRedirect)}`);
	assert.equal(new URL(r.to).origin, V2);
	assert.ok(r.set.includes(`${ADMIN_COOKIE}=`));
});

test("a client who asks for the new app lands in the client dashboard", async () => {
	portals = ["client"];
	const r = await post(on, "/api/auth/login", { email: "a@example.test", password: "x", portal: "admin-v2" });
	assert.equal(new URL(r.to).origin, CLIENT);
});

test("admin and client sign-ins end where they did", async () => {
	for (const base of [on, off]) {
		for (const [portal, name, url] of [["admin", ADMIN_COOKIE, ADMIN], ["client", CLIENT_COOKIE, CLIENT]]) {
			portals = ["admin", "client"];
			const login = await post(base, "/api/auth/login", { email: "a@example.test", password: "x", portal });
			assert.equal(new URL(login.to).origin, url);
			assert.ok(login.set.includes(`${name}=`));
			assert.equal(new URL((await get(base, `/?portal=${portal}`, cookie(name))).to).origin, url);
			const link = await get(base, `/auth/confirm?token_hash=h&type=magiclink&redirect_to=${encodeURIComponent(`${AUTH}/?portal=${portal}`)}`);
			assert.equal(new URL(link.to).origin, url);
			assert.equal((await get(base, `/logout?portal=${portal}`)).to, `${AUTH}/login?portal=${portal}`);
		}
	}
});

test("with no address set for the new app, it is not available", async () => {
	portals = ["admin"];
	assert.equal((await get(off, handoff, cookie(ADMIN_COOKIE))).to, `${AUTH}/access-denied`);
	const r = await post(off, "/api/auth/login", { email: "a@example.test", password: "x", portal: "admin-v2" });
	assert.equal(new URL(r.to).origin, ADMIN);
});
