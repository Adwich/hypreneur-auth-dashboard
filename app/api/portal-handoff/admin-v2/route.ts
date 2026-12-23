// The new admin app (hypreneur-admin-app) asks here who is signed in, while it
// is served from its own origin and can't read the admin portal's cookie.
//
// Signed in with the admin cookie and holding the admin portal: back to its
// /auth/finalize with the ACCESS token only, in the URL fragment. The refresh
// token stays here: used from two origins it would be rotated twice and
// Supabase would end the session everywhere. The new app makes a session of its
// own from the access token (its app/api/session).
//
// `state` is the new app's own random value, given back as it came, so it only
// takes an answer it asked for. The address is ADMIN_V2_APP_URL, never one from
// the request. `from` is the address the app is open on: when it is another of
// its addresses, the person is sent to the right one first, without a token (a
// host they have not opened yet may stand behind a login that would see it).

import { NextRequest, NextResponse } from "next/server";
import { resolvePortal } from "@/lib/auth/portal";
import {
	ADMIN_V2_PORTAL,
	getAdminV2AppUrl,
	getAuthAppUrl,
} from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const STATE = /^[A-Za-z0-9_-]{16,64}$/;

const sendTo = (url: URL) =>
	NextResponse.redirect(url, {
		headers: {
			"Cache-Control": "no-store",
			"Referrer-Policy": "no-referrer",
		},
	});

export async function GET(request: NextRequest) {
	const appUrl = getAdminV2AppUrl();
	const state = request.nextUrl.searchParams.get("state") ?? "";

	if (!appUrl) {
		return sendTo(new URL("/access-denied", getAuthAppUrl()));
	}
	if (
		!STATE.test(state) ||
		request.nextUrl.searchParams.get("from") !== appUrl
	) {
		// Not asked by the new app, or from another address of it: it starts
		// again from its own page.
		return sendTo(new URL("/", appUrl));
	}

	const supabase = await createSupabaseServerClient({
		portal: ADMIN_V2_PORTAL,
	});
	const loginUrl = new URL("/login", getAuthAppUrl());
	loginUrl.searchParams.set("portal", ADMIN_V2_PORTAL);

	const { data } = await supabase.auth.getSession();
	if (!data.session) {
		return sendTo(loginUrl);
	}

	let isAdmin: boolean;
	try {
		isAdmin = (await resolvePortal(supabase)).portals.includes("admin");
	} catch {
		// The session was ended elsewhere, or the database didn't answer.
		loginUrl.searchParams.set(
			"error",
			"We could not check your access. Sign in again."
		);
		return sendTo(loginUrl);
	}
	if (!isAdmin) {
		return sendTo(new URL("/access-denied", getAuthAppUrl()));
	}

	const target = new URL("/auth/finalize", appUrl);
	target.hash = new URLSearchParams({
		handoff: data.session.access_token,
		state,
	}).toString();
	return sendTo(target);
}
