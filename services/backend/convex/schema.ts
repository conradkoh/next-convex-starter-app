import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';

import {
  paymentPlanKey,
  paymentProductIds,
  paymentScopeFields,
  paymentProviderStatus,
  subscriptionStatus,
} from '../modules/payments/config';

/**
 * Database schema definition for the application.
 * Defines all tables, their fields, and indexes for optimal querying.
 *
 * DEPRECATION NOTICE: The fields `expiresAt` and `expiresAtLabel` in the sessions table
 * are deprecated and no longer used for session expiry. They are only kept for migration
 * compatibility and will be removed in a future migration.
 */
export default defineSchema({
  /**
   * Application metadata and version tracking.
   */
  appInfo: defineTable({
    latestVersion: v.string(),
  }),

  /**
   * Presentation state management for real-time presentation controls.
   * Tracks current slide and active presenter information.
   */
  presentationState: defineTable({
    key: v.string(), // The presentation key that identifies this presentation
    currentSlide: v.number(), // The current slide number
    lastUpdated: v.number(), // Timestamp of last update
    activePresentation: v.optional(
      v.object({
        presenterId: v.string(), // Session ID of the current presenter
      })
    ), // Optional object containing presenter information
  }).index('by_key', ['key']),

  /**
   * Discussion state management for collaborative discussions.
   * Tracks discussion lifecycle, conclusions, and metadata.
   */
  discussionState: defineTable({
    key: v.string(), // Unique identifier for the discussion
    title: v.string(), // Title of the discussion
    isActive: v.boolean(), // Whether the discussion is active or concluded
    createdAt: v.number(), // When the discussion was created
    conclusions: v.optional(
      v.array(
        v.object({
          text: v.string(), // The conclusion text
          tags: v.array(v.string()), // Optional tags for categorizing the conclusion (e.g., "task", "decision", "action", etc.)
        })
      )
    ), // Conclusions for this discussion
    concludedAt: v.optional(v.number()), // When the discussion was concluded
    concludedBy: v.optional(v.string()), // Session ID of who concluded the discussion
  }).index('by_key', ['key']),

  /**
   * Individual messages within discussions.
   * Stores message content, sender information, and timestamps.
   */
  discussionMessages: defineTable({
    discussionKey: v.string(), // The discussion this message belongs to
    name: v.string(), // Name of the person who wrote the message
    message: v.string(), // The content of the message
    timestamp: v.number(), // When the message was sent
    sessionId: v.optional(v.string()), // Session ID of the sender (optional)
  }).index('by_discussion', ['discussionKey']),

  /**
   * Checklist state management for collaborative task tracking.
   * Tracks checklist lifecycle and metadata.
   */
  checklistState: defineTable({
    key: v.string(), // Unique identifier for the checklist
    title: v.string(), // Title of the checklist
    isActive: v.boolean(), // Whether the checklist is active or concluded
    createdAt: v.number(), // When the checklist was created
    concludedAt: v.optional(v.number()), // When the checklist was concluded
    concludedBy: v.optional(v.string()), // Session ID of who concluded the checklist
  }).index('by_key', ['key']),

  /**
   * Individual items within checklists.
   * Stores item content, completion status, ordering, and audit trail.
   */
  checklistItems: defineTable({
    checklistKey: v.string(), // The checklist this item belongs to
    text: v.string(), // The item text/description
    isCompleted: v.boolean(), // Whether the item is completed
    order: v.number(), // Display order
    createdAt: v.number(), // When the item was created
    completedAt: v.optional(v.number()), // When the item was completed
    createdBy: v.optional(v.string()), // Session ID of who created the item
    completedBy: v.optional(v.string()), // Session ID of who completed the item
  })
    .index('by_checklist', ['checklistKey'])
    .index('by_checklist_order', ['checklistKey', 'order']),

  /**
   * Attendance tracking for events and meetings.
   * Records attendance status, reasons, and participant information.
   */
  attendanceRecords: defineTable({
    attendanceKey: v.string(), // The attendance session key (hardcoded)
    timestamp: v.number(), // When the attendance was recorded
    userId: v.optional(v.id('users')), // Optional user ID (for authenticated users)
    name: v.optional(v.string()), // Name (required for anonymous users)
    status: v.optional(v.union(v.literal('attending'), v.literal('not_attending'))), // Attendance status
    reason: v.optional(v.string()), // Optional reason for not attending
    remarks: v.optional(v.string()), // Optional remarks for attending
    isManuallyJoined: v.optional(v.boolean()), // Whether this person manually joined the list (vs being in expected list)
  })
    .index('by_attendance', ['attendanceKey'])
    .index('by_name_attendance', ['attendanceKey', 'name'])
    .index('by_user_attendance', ['attendanceKey', 'userId']),

  /**
   * User accounts supporting authenticated, anonymous, and Google OAuth users.
   * Stores user credentials, names, and recovery information.
   */
  users: defineTable(
    v.union(
      v.object({
        type: v.literal('full'),
        name: v.string(),
        username: v.optional(v.string()),
        email: v.string(),
        recoveryCode: v.optional(v.string()),
        accessLevel: v.optional(v.union(v.literal('user'), v.literal('system_admin'))),
        roleNames: v.optional(v.array(v.string())),
        google: v.optional(
          v.object({
            id: v.string(),
            email: v.string(),
            verified_email: v.optional(v.boolean()),
            name: v.string(),
            given_name: v.optional(v.string()),
            family_name: v.optional(v.string()),
            picture: v.optional(v.string()),
            locale: v.optional(v.string()),
            hd: v.optional(v.string()),
          })
        ),
        invitedByInviteId: v.optional(v.id('invites')),
      }),
      v.object({
        type: v.literal('anonymous'),
        name: v.string(), //system generated name
        recoveryCode: v.optional(v.string()),
        accessLevel: v.optional(v.union(v.literal('user'), v.literal('system_admin'))),
        roleNames: v.optional(v.array(v.string())),
      })
    )
  )
    .index('by_username', ['username'])
    .index('by_email', ['email'])
    .index('by_name', ['name'])
    .index('by_googleId', ['google.id']),

  /**
   * User sessions for authentication and state management.
   * Links session IDs to user accounts with creation timestamps.
   */
  sessions: defineTable({
    sessionId: v.string(), //this is provided by the client
    userId: v.optional(v.id('users')), // undefined for pre-auth invite sessions
    pendingInviteId: v.optional(v.id('invites')),
    createdAt: v.number(),
    authMethod: v.optional(
      v.union(
        v.literal('google'), // Authenticated via Google OAuth
        v.literal('login_code'), // Authenticated via login code
        v.literal('recovery_code'), // Authenticated via recovery code
        v.literal('anonymous'), // Anonymous session
        v.literal('username_password') // Traditional username/password (for future use)
      )
    ), // How the user authenticated for this session
    expiresAt: v.optional(v.number()), // DEPRECATED: No longer used for session expiry. Kept for migration compatibility.
    expiresAtLabel: v.optional(v.string()), // DEPRECATED: No longer used for session expiry. Kept for migration compatibility.
    // Device and activity tracking for session management
    lastActivityAt: v.optional(v.number()), // Timestamp of last activity
    deviceInfo: v.optional(
      v.object({
        userAgent: v.optional(v.string()), // Raw user agent string
        browser: v.optional(v.string()), // Browser name (e.g., "Chrome", "Firefox")
        os: v.optional(v.string()), // Operating system (e.g., "Windows", "macOS", "iOS")
        device: v.optional(v.string()), // Device type (e.g., "Desktop", "Mobile", "Tablet")
      })
    ),
  })
    .index('by_sessionId', ['sessionId'])
    .index('by_userId', ['userId']),

  /**
   * High-frequency session activity projection.
   * Stores the latest activity timestamp per session outside the `sessions`
   * row to avoid invalidating session reads on every heartbeat.
   *
   * `sessions.lastActivityAt` is retained as the migration/rolling-deploy
   * compatibility mirror: it is dual-written alongside this projection, and
   * reads fall back to it while projection rows are incomplete or absent
   * (e.g. after deploy-before-migrate or backfill failure).
   */
  sessionActivity: defineTable({
    sessionId: v.id('sessions'),
    lastActivityAt: v.number(),
  }).index('by_sessionId', ['sessionId']),

  /**
   * Temporary login codes for cross-device authentication.
   * Stores time-limited codes for secure device-to-device login.
   */
  loginCodes: defineTable({
    code: v.string(), // The 8-letter login code
    userId: v.id('users'), // The user who generated this code
    createdAt: v.number(), // When the code was created
    expiresAt: v.number(), // When the code expires (1 minute after creation)
  }).index('by_code', ['code']),

  /**
   * Rate limiting for login attempts to prevent brute force attacks.
   * Tracks failed login attempts per session with automatic lockout.
   */
  loginAttempts: defineTable({
    sessionId: v.string(), // The session making the attempt
    attemptCount: v.number(), // Number of failed attempts in the window
    lastAttemptAt: v.number(), // Timestamp of the last attempt
    lockedUntil: v.optional(v.number()), // If locked out, when the lockout expires
  }).index('by_sessionId', ['sessionId']),

  /**
   * Authentication provider configuration for dynamic auth provider setup.
   * Supports multiple auth providers (Google, GitHub, etc.) with unified structure.
   */
  auth_providerConfigs: defineTable({
    type: v.union(v.literal('google')), // Auth provider type (extensible for future providers)
    enabled: v.boolean(), // Whether this auth provider is enabled
    projectId: v.optional(v.string()), // Google Cloud Project ID (optional, for convenience links)
    clientId: v.optional(v.string()), // OAuth client ID
    clientSecret: v.optional(v.string()), // OAuth client secret (encrypted storage recommended)
    redirectUris: v.array(v.string()), // Allowed redirect URIs for OAuth
    configuredBy: v.id('users'), // User who configured this (must be system_admin)
    configuredAt: v.number(), // When this configuration was created/updated
  }).index('by_type', ['type']),

  /**
   * Polar payment provider configuration. A singleton row per deployment, selected by `by_provider`.
   * Holds the scope, credentials, and catalog product IDs. `enabled` is the only activation switch.
   * Timestamps are epoch milliseconds. `revision` starts at 1 and increases on each real change.
   */
  payment_providerConfigs: defineTable({
    ...paymentScopeFields,
    appOrigin: v.string(),
    accessToken: v.string(),
    webhookSecret: v.string(),
    productIds: paymentProductIds,
    enabled: v.boolean(),
    configuredBy: v.id('users'),
    configuredAt: v.number(),
    revision: v.number(),
  }).index('by_provider', ['provider']),

  /**
   * Polar subscriptions, scoped to provider, environment, and organization.
   * Each row is the reconciled projection of one provider subscription for one local user.
   * Timestamps are epoch milliseconds.
   */
  payment_subscriptions: defineTable({
    ...paymentScopeFields,
    userId: v.id('users'),
    subscriptionId: v.string(),
    productId: v.string(),
    planKey: paymentPlanKey,
    customerId: v.string(),
    providerStatus: paymentProviderStatus,
    status: subscriptionStatus,
    currentPeriodEnd: v.number(),
    endedAt: v.union(v.number(), v.null()),
    cancelAtPeriodEnd: v.boolean(),
    revoked: v.boolean(),
    priority: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_scope_subscription', ['provider', 'environment', 'organizationId', 'subscriptionId'])
    .index('by_scope_customer', ['provider', 'environment', 'organizationId', 'customerId'])
    .index('by_scope_user_priority', [
      'provider',
      'environment',
      'organizationId',
      'userId',
      'priority',
      'createdAt',
      'subscriptionId',
    ])
    .index('by_user_provider_priority', [
      'userId',
      'provider',
      'priority',
      'createdAt',
      'subscriptionId',
    ])
    .index('by_scope_priority', ['provider', 'environment', 'organizationId', 'priority']),

  /** One row per user; times are epoch milliseconds and provider URLs are never stored. */
  payment_checkoutAttempts: defineTable({
    userId: v.id('users'),
    ...paymentScopeFields,
    planKey: paymentPlanKey,
    catalogId: v.string(),
    state: v.union(
      v.object({ phase: v.literal('creating'), claimUntil: v.number() }),
      v.object({ phase: v.literal('issued'), checkoutId: v.string(), expiresAt: v.number() })
    ),
  }).index('by_user', ['userId']),

  /**
   * Compact receipts for verified Polar webhook deliveries, one per webhook ID.
   * `cursor` exists only on accepted events. Its microsecond values order provider snapshots.
   */
  payment_webhookEvents: defineTable({
    ...paymentScopeFields,
    webhookId: v.string(),
    outcome: v.union(v.literal('accepted'), v.literal('stale')),
    cursor: v.optional(
      v.object({
        subscription: v.id('payment_subscriptions'),
        providerRevisionUs: v.number(),
        eventUs: v.number(),
        terminalRank: v.number(),
      })
    ),
  })
    .index('by_scope_webhook', ['provider', 'environment', 'organizationId', 'webhookId'])
    .index('by_subscription_cursor', [
      'cursor.subscription',
      'cursor.providerRevisionUs',
      'cursor.eventUs',
      'cursor.terminalRank',
      'webhookId',
    ]),

  payment_providerSelection: defineTable({
    key: v.literal('active'),
    activeProvider: v.union(v.literal('polar'), v.literal('stripe')),
    revision: v.number(),
    configuredBy: v.id('users'),
    configuredAt: v.number(),
  }).index('by_key', ['key']),

  /**
   * Login requests for authentication provider flows (e.g., Google OAuth).
   * Tracks the state of a login attempt and links to sessions and users.
   */
  auth_loginRequests: defineTable({
    sessionId: v.string(), // Session initiating the login
    status: v.union(v.literal('pending'), v.literal('completed'), v.literal('failed')), // Status of the login request
    error: v.optional(v.string()), // Error message if failed
    createdAt: v.number(), // Timestamp of creation
    completedAt: v.optional(v.number()), // Timestamp of completion
    provider: v.union(v.literal('google')), // e.g., 'google'
    expiresAt: v.number(), // When this login request expires (15 minutes from creation)
    redirectUri: v.string(), // The OAuth redirect URI used for this login request
  }),

  /**
   * Connect requests for authentication provider account linking flows (e.g., Google OAuth).
   * Tracks the state of a connect attempt and links to sessions and users.
   * Separate from login requests to make flow types explicit and ensure proper validation.
   */
  /**
   * Invite codes for controlled signup via invite-only registration.
   */
  invites: defineTable({
    code: v.string(),
    inviteeName: v.string(),
    inviteeEmail: v.string(),
    createdBy: v.id('users'),
    createdAt: v.number(),
    expiresAt: v.optional(v.number()), // undefined = indefinite
    disabled: v.boolean(),
    usedAt: v.optional(v.number()),
    usedByUserId: v.optional(v.id('users')),
  })
    .index('by_code', ['code'])
    .index('by_createdBy', ['createdBy']),

  auth_connectRequests: defineTable({
    sessionId: v.string(), // Session initiating the connect
    status: v.union(v.literal('pending'), v.literal('completed'), v.literal('failed')), // Status of the connect request
    error: v.optional(v.string()), // Error message if failed
    createdAt: v.number(), // Timestamp of creation
    completedAt: v.optional(v.number()), // Timestamp of completion
    provider: v.union(v.literal('google')), // e.g., 'google'
    expiresAt: v.number(), // When this connect request expires (15 minutes from creation)
    redirectUri: v.string(), // The OAuth redirect URI used for this connect request
  }),
});
