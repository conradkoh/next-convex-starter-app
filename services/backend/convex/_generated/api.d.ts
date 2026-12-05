/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as admin_invites from "../admin/invites.js";
import type * as admin_users from "../admin/users.js";
import type * as appinfo from "../appinfo.js";
import type * as attendance from "../attendance.js";
import type * as auth from "../auth.js";
import type * as auth_google from "../auth/google.js";
import type * as checklists from "../checklists.js";
import type * as cleanupTasks from "../cleanupTasks.js";
import type * as crypto from "../crypto.js";
import type * as discussions from "../discussions.js";
import type * as e2e from "../e2e.js";
import type * as http from "../http.js";
import type * as migrations from "../migrations.js";
import type * as payments from "../payments.js";
import type * as polarWebhook from "../polarWebhook.js";
import type * as presentations from "../presentations.js";
import type * as serviceDesk from "../serviceDesk.js";
import type * as sessionActivity from "../sessionActivity.js";
import type * as sessions from "../sessions.js";
import type * as stripeWebhook from "../stripeWebhook.js";
import type * as system_auth_google from "../system/auth/google.js";
import type * as system_payments_admin from "../system/payments/admin.js";
import type * as system_payments_polar from "../system/payments/polar.js";
import type * as system_payments_selection from "../system/payments/selection.js";
import type * as system_payments_shared from "../system/payments/shared.js";
import type * as system_payments_stripe from "../system/payments/stripe.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "admin/invites": typeof admin_invites;
  "admin/users": typeof admin_users;
  appinfo: typeof appinfo;
  attendance: typeof attendance;
  auth: typeof auth;
  "auth/google": typeof auth_google;
  checklists: typeof checklists;
  cleanupTasks: typeof cleanupTasks;
  crypto: typeof crypto;
  discussions: typeof discussions;
  e2e: typeof e2e;
  http: typeof http;
  migrations: typeof migrations;
  payments: typeof payments;
  polarWebhook: typeof polarWebhook;
  presentations: typeof presentations;
  serviceDesk: typeof serviceDesk;
  sessionActivity: typeof sessionActivity;
  sessions: typeof sessions;
  stripeWebhook: typeof stripeWebhook;
  "system/auth/google": typeof system_auth_google;
  "system/payments/admin": typeof system_payments_admin;
  "system/payments/polar": typeof system_payments_polar;
  "system/payments/selection": typeof system_payments_selection;
  "system/payments/shared": typeof system_payments_shared;
  "system/payments/stripe": typeof system_payments_stripe;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  aggregate: import("@convex-dev/aggregate/_generated/component.js").ComponentApi<"aggregate">;
  migrations: import("@convex-dev/migrations/_generated/component.js").ComponentApi<"migrations">;
};
