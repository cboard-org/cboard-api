# CBuilder sign-up, Cboard email verification and GTM tracking

**Status** cboard-api implemented (§5.1), CBuilder and GTM pending, handed over separately · **Updated** 2026-12-29 · **Branch** `feat/cbuilder-signup` (cboard-api)
**Repos** `cboard-api`, `cboard-ai-builder` (CBuilder) · **GTM** `GTM-5NPJBLKN`

## 1. Problem and scope

CBuilder currently redirects sign-up to Cboard through `getCboardSignupURL()`. Cboard owns the email link and confirmation page, so CBuilder cannot reliably observe completion. Both products share user accounts. A CBuilder registration must satisfy the same email ownership check as Cboard before a password can be used in either product.

Cboard already creates a temporary user, hashes the password, sends a link and promotes the record on confirmation. However, `POST /user` also returns the activation token in `url`. Anyone who receives that response can confirm without opening the email. **Remove this field from the Cboard API before releasing CBuilder registration.** The Cboard app's `SignUp.component.js` reads `success` and `message`, and its existing `/activate/:url` page calls `POST /user/activate/{url}`. Preserve that flow. No Cboard frontend change is expected.

## 2. Goals

1. Offer localized sign-up, verification and recovery within CBuilder, backed by the shared Cboard verification service.
2. Measure new accounts and existing Cboard users separately at their first successful CBuilder login.
3. Persist one logical event per user, retry interrupted browser delivery and measure gaps between API and analytics counts.
4. Configure GA4, Google Ads and Meta Pixel through GTM with Consent Mode v2.

Server-side conversion APIs and historical backfill remain out of scope.

## 3. Decisions

| Topic | Decision |
|---|---|
| API access | Only CBuilder's Next.js server calls `/cbuilder/*` with `INTERNAL_API_KEY`. Bind event access to the authenticated user as well. |
| Email registration | Require Cboard email verification. Keep the password hashed in the temporary record. After confirmation, ask the user to sign in. Never retain the password for automatic login. |
| Existing account | Return `409 CBOARD_ACCOUNT_EXISTS` and offer sign-in or password recovery. |
| Pending account | Preserve the original registration, credentials, terms and source. Offer a rate-limited resend to the original mailbox using the original product's link. |
| Social login | Use a dedicated CBuilder OAuth route. Only link by email when ownership is established. Require sign-in to the existing account if ownership is uncertain. |
| Attribution | Set `signupSource` only at creation. Set `cbuilderActivatedAt` only on first successful CBuilder login. Email confirmation alone never records a conversion. |
| Delivery | Persist an opaque event ID and pending state in the API. NextAuth carries the event to the browser. Acknowledge the GTM handoff and retry interrupted deliveries with the same ID. |
| Consent | Default to denied in the EEA, UK, Switzerland and unknown regions. The proposed opt-out default elsewhere requires legal review before launch. |

## 4. Flow and event semantics

```text
CBuilder signup form → Next.js server → POST /cbuilder/user
    → pending Cboard user + branded email → 202 → check inbox
    → open CBuilder link → confirm → Next.js server → POST /user/activate/{url}
    → permanent Cboard account → sign in with credentials → POST /cbuilder/login

Google / Facebook / Apple → NextAuth → POST /cbuilder/login/oauth/{provider}

Successful CBuilder login → atomically record first login and pending event
    → NextAuth JWT/session → AnalyticsEventBridge → dataLayer → GTM
    → authenticated server action acknowledges handoff → clear session event
```

| Situation | Result |
|---|---|
| Form submission, email confirmation, failed login or ordinary Cboard login | No event |
| First CBuilder login for an account created through CBuilder | `sign_up` |
| First CBuilder login for an existing Cboard account, including a newly linked provider | `cbuilder_activation` |
| Later login | No new event. Recover an unacknowledged event with its original ID and method. |

`method` is the first successful CBuilder sign-in method. A verified user who never logs into CBuilder produces no conversion. Report verified registrations separately if needed.

## 5. Work breakdown

### 5.1 cboard-api

> Implementation note: `POST /user` follows `signUpReturnsActivationCode` from `master`. It is off in production unless `SIGNUP_RETURNS_ACTIVATION_CODE=true`, and on in development and tests, so Postman does not need a QA inbox. The `/cbuilder/*` endpoints never return the code.

**A1. Fix Cboard verification and share it with CBuilder** (`api/controllers/user.js`, `api/mail/index.js`, `api/mail/email-verification.js`)

- Keep the Cboard `POST /user` status 200 and return only `{ success: 1, message }`. Remove `url` from both properties and required fields of Swagger `TempUserResponse`. Never return activation secrets in registration, resend or error responses, including in test environments. Redact token-bearing paths and mail bodies from logs.
- Reuse `nev.createTempUser`, its existing bcrypt hashing callback and `nev.confirmTempUser` for both products. Fail closed on hashing errors. The User pre-save hook only validates presence. Test that the password is hashed exactly once and works after promotion.
- Keep Cboard's current activation URLs and origin allowlist. For CBuilder, use a configured, environment-specific trusted base URL and validated locale. Render branded verification and confirmation mail per request without mutating shared mail configuration. Include the 24-hour lifetime and instructions for unsolicited requests.
- Reuse `POST /user/activate/{url}` from the CBuilder server. Check the 24-hour deadline on lookup, even before MongoDB TTL cleanup. Handle expired records on re-registration. Make confirmation single-use under concurrent requests. Preserve the pending record on failed promotion, enforce unique email, and never overwrite a permanent account created in the meantime.
- Once promotion succeeds, a confirmation-email failure must not report a failed activation. Log a redacted delivery failure and retry mail separately. Review previously issued tokens exposed in responses and reissue outstanding links through email during cutover.

**A2. Data and access controls** (`api/models/User.js` and shared helpers)

- Add optional `signupSource: 'cbuilder'`, `termsAcceptedAt: Date`, `cbuilderActivatedAt: Date` and a pending analytics event subdocument. Leave the activation date absent until first login. Add a sparse date index for reporting. Verify that temporary user generation and promotion preserve source, locale and terms.
- Exclude internal fields from `toJSON` and ordinary user responses. Prevent clients from setting them through public creation or update paths, including Cboard's current `new User(req.body)`. Use explicit field allowlists.
- Extract `hasValidInternalApiKey`. Require it on every new CBuilder endpoint. Enforce throttling by trusted client IP and email on registration, resend and login at the public boundary. Limit activation attempts too. Do not use the Next.js server IP as the visitor's location.

**A3. Registration and resend** (`api/controllers/cbuilder.js`, `api/swagger/swagger.yaml`)

- `POST /cbuilder/user` accepts name, email, password, `isTermsAccepted === true` and optional locale from `APP_LANGS`. Validate on the server, align email handling with Cboard and return 400 on invalid input. Set `signupSource: 'cbuilder'`, `termsAcceptedAt: now` and `isFirstLogin: true` server-side.
- Return `202 { success: 1, message }` after verification mail is accepted for delivery. On send failure, preserve the pending user and offer retry. Return 409 with `CBOARD_ACCOUNT_EXISTS` for permanent users or `VERIFICATION_PENDING` for active pending registrations from either product. Handle concurrent duplicates consistently. These distinct responses reveal account status, so monitor abuse and throttle attempts.
- `POST /cbuilder/user/resend` accepts email and returns the same generic 202 for existing, absent and expired registrations. Only send for an active pending record. Preserve its original expiry and product. Do not let repeated unauthenticated requests invalidate a working link. Review the unused `resendVerificationEmail` helper before reuse because it currently rotates the token before sending.

**A4. Authentication and attribution**

- `POST /cbuilder/login` shares credential authentication and response building with `/user/login`. Only permanent users can authenticate. Preserve the existing Cboard response and session behavior.
- Add `POST /cbuilder/login/oauth/{provider}` for Google, Facebook and Apple. Reuse the existing provider logic with explicit CBuilder context. Keep `/login/oauth/{provider}` and ordinary Passport callbacks free of CBuilder attribution. Propagate authentication errors before recording events.
- Distinguish provider lookup, linking and actual creation in `createOrUpdateUser`. Set the source only on new CBuilder accounts. Establish trusted provider identity and email ownership before linking. Never promote a pending password via OAuth. If a verified provider creates the permanent account, invalidate the conflicting pending link after successful creation and retain no pending password on the new account.

**A5. Durable event delivery**

- After authentication succeeds, use one conditional `findOneAndUpdate` matching the user and `cbuilderActivatedAt: { $exists: false }`. Set the date and pending event together. Generate a random UUID independent of the user ID. Persist the event name, method, ID and creation time. Only the winning login creates an event.
- Add `cbuilder: { event, method, eventId }` to CBuilder login responses or `cbuilder: null` when no event is due. Use a short atomic delivery lease so concurrent logins or tabs cannot claim the same pending event simultaneously. Allow recovery after lease expiry on session refresh or later login.
- Provide `POST /cbuilder/analytics/claim` and `POST /cbuilder/analytics/ack` through authenticated Next.js server actions. Require the internal key and validate the user's API credential separately. Derive ownership from authentication. Match the event ID on acknowledgement and make retries idempotent. Clear the pending payload while retaining the activation date. Expire stale pending events after a documented retention window.
- Acknowledgement means the browser queued the event, not that any vendor counted it. A crash between push and acknowledgement can still cause a duplicate. Reuse the ID, monitor retries and reconcile aggregate counts. Analytics failures must never block a valid login.

**A6. Swagger and automated tests**

- Document new routes, credentials, error codes and response schemas. Update `test/controllers/user.js`, `test/helper.js` and `test/postman/cboard-api.postman_collection.json` to obtain activation links from mocked mail or a QA inbox. Remove Postman token logging. Assert both registration responses omit tokens.
- Add `test/controllers/cbuilder.js` coverage for invalid keys, fields, terms, duplicates, pending users from both products, resends, expiry before TTL deletion, mail failures, replay, concurrent confirmation and login before/after verification. Verify branded links, hashing, field preservation and protection against client-supplied attribution.
- Test all four login methods, existing-account linking, simultaneous first logins, interrupted delivery, lease recovery, repeated or wrong-user acknowledgements and ordinary Cboard login regressions. Assert one logical event and no new event after acknowledgement.

### 5.2 CBuilder (`cboard-ai-builder`)

**B1. Server API client** (`src/lib/cboard-api/auth.ts`, `types.ts`)

- Add registration, resend, activation, claim and acknowledgement helpers. Map the two 409 codes to distinct UI states. Route credentials and OAuth through the new CBuilder endpoints when enabled. Keep keys and user API credentials server-side.
- Type `cbuilder` as an optional nullable event with the two event names, four methods and opaque event ID.

**B2. Localized registration and activation**

- Replace `getCboardSignupURL()` and its callers with a localized `/signup` link. Match Cboard's required name, email, password, confirmation and terms checkbox. Link to `cboard.io/terms-of-use` and `cboard.io/privacy`. Validate matching passwords before sending the registration request from a server action.
- On 202, clear password fields and show inbox instructions, expiry and resend. For pending users, explain that the original email may point to Cboard. For confirmed users, offer sign-in and recovery. Keep email addresses out of URLs and analytics.
- Use a localized `/[locale]/activate#token=…` email link. Read the fragment in the browser, remove it immediately from the address bar and pass the token to a server action only after an explicit confirmation click. This keeps email scanners from consuming the link on page load. Exclude activation from tracking and third-party scripts, including the layout GTM snippet. Do not persist the token.
- Show success with a sign-in link, allow recovery from expired or used links, and support opening the email in another browser. Validate any return path as local. Translate all states in `src/intl/dictionaries/*` and expose required namespaces through the layout.

**B3. NextAuth** (`src/lib/next-auth/config.ts`, `next-auth.d.ts`)

- Copy the credentials or OAuth response event to `token.pendingAnalyticsEvent` and expose it as `session.pendingAnalyticsEvent`. Keep it separate from `PICK_KEYS` and `cboard_user`.
- Recover pending events through the authenticated claim flow. Clear only the matching event after server acknowledgement. Never accept an event payload or an arbitrary clear flag from the client. Clear stale session data on account changes.

**B4. Analytics bridge** (`src/app/[locale]/layout.tsx`)

- Mount a shared `SessionProvider` and `AnalyticsEventBridge` on eligible pages. Coordinate existing nested providers. Wait for consent defaults and saved choices to initialize before dispatch.
- Guard by event ID across renders and tabs, use the API lease for recovery, push the §5.4 payload with `sendGTMEvent`, then acknowledge and refresh the session. Retry failed acknowledgements without pushing again when the local handoff is known. Limit retries and respect consent. Never replay a denied conversion later to bypass the user's choice.

**B5. Consent Mode v2**

- Before loading GTM on eligible pages, initialize `dataLayer` and set `ad_storage`, `ad_user_data`, `ad_personalization` and `analytics_storage` to denied. Apply the saved choice from the first-party `cb_consent` cookie before dispatch. Without a choice, grant defaults only in explicitly approved regions identified by a trusted CDN country header. Keep unknown regions denied. Avoid caching one visitor's consent or country for another.
- Add a localized `ConsentBanner` with Accept all, Reject all and Customize. Provide separate Analytics and Ads toggles. Show the banner until a choice in opt-in regions and a dismissible notice in approved opt-out regions. Add Cookie settings to the footer.
- Persist the choice for 12 months subject to review. Call `gtag('consent', 'update', …)` when preferences change. Ensure withdrawal stops further disallowed tracking, including an already loaded Meta Pixel.

### 5.3 GTM container `GTM-5NPJBLKN`

| Type | Name | Configuration |
|---|---|---|
| Variable | `DLV - event_id` | Data Layer Variable `event_id` |
| Variable | `DLV - method` | Data Layer Variable `method` |
| Trigger | `CE - sign_up` | Custom Event `sign_up` |
| Trigger | `CE - cbuilder_activation` | Custom Event `cbuilder_activation` |
| Tag | `GA4 - sign_up` | GA4 Event `sign_up`, params `method`, `event_id` |
| Tag | `GA4 - cbuilder_activation` | GA4 Event `cbuilder_activation`, params `method`, `event_id` |
| Tag | `Ads - Conversion Linker` | All eligible pages |
| Tag | `Ads - Sign-up conversion` | Trigger `CE - sign_up`, Transaction ID `{{DLV - event_id}}` (conversion ID and label from the Ads account) |
| Tag | `Meta - Base Pixel` | All eligible pages; **additional consent required: `ad_storage`** |
| Tag | `Meta - CompleteRegistration` | `fbq('track','CompleteRegistration',{method},{eventID: event_id})`; consent `ad_storage` |
| Tag | `Meta - CBuilderActivation` | `fbq('trackCustom','CBuilderActivation',{method},{eventID: event_id})`; consent `ad_storage` |

- In GA4, mark `sign_up` and `cbuilder_activation` as **key events**.
- Turn on **Consent Overview** in the container settings. GA4 and Ads tags have built-in consent checks; Meta tags need
  the additional-consent setting shown above.
- Validate cookieless Google pings under the approved consent configuration. Block Meta when Ads consent is denied. Exclude activation pages from every trigger.

### 5.4 dataLayer contract

```ts
type CBuilderEvent = {
  event: 'sign_up' | 'cbuilder_activation'
  method: 'email' | 'google' | 'facebook' | 'apple'
  event_id: string // Random UUID persisted by the API and reused on retries
}
```

Do not include names, email addresses, MongoDB IDs, activation links, tokens or credentials. Check automatically captured page URLs and referrers as well as custom parameters. Validate duplicate handling separately for each destination. A shared ID alone does not guarantee deduplication.

## 6. Rollout and rollback

| Step | Change | Release gate |
|---|---|---|
| 1 | Ship the Cboard verification fix independently. Coordinate removal of `url` with clients, test helpers and Postman. Invalidate outstanding exposed tokens and issue replacement links to affected pending users by email. | QA confirms the current Cboard app can register, verify and log in. Old tokens fail and replacement links work. |
| 2 | Deploy the shared API changes and isolated CBuilder endpoints. Leave existing login routes unchanged. | A1–A6 tests pass, trusted mail origins are configured and pending users survive the rollout. |
| 3 | Deploy CBuilder to QA and configure a GTM QA environment. Keep production registration and attribution behind a release flag. | Run §7, verify GTM Preview and resolve §8. |
| 4 | Deploy CBuilder with activation and recovery pages available before sending links. Publish the approved GTM version, then enable registration and attribution together. | Monitor email failures, activation and login success, pending event age, retries and conversion counts for 48 hours. |

**Rollback** Disable new CBuilder registrations and switch back to the existing login routes. Restore the previous GTM version if necessary. Keep the activation page, resend support and shared verification service available for outstanding links. Preserve source, activation dates and pending events. Never restore token-bearing registration responses.

**Reporting** There is no backfill. Previous CBuilder users generate one `cbuilder_activation` on their first login after launch. Annotate the launch in GA4 and Ads/Meta reports. Treat roughly the first 30 days as a transition period. Use only `sign_up` for Google Ads conversions and exclude `CBuilderActivation` from Meta optimization during that window.

## 7. QA checklist

### Email verification in both products

- [ ] Register through Cboard and CBuilder separately. Verify the correct sender, branding, locale and environment in the inbox. Confirm no activation secret appears in registration responses, analytics or logs.
- [ ] Try password login in both products before verification. Both fail. Open a CBuilder link in a different browser. Loading the page alone does not activate the user.
- [ ] Confirm the email and sign in. Check the password works in both products, source and terms survive promotion, and only the first CBuilder login creates a conversion.
- [ ] Repeat registration with a pending Cboard email. Verify its original credentials, link and source remain intact. Confirm through Cboard, then expect `cbuilder_activation` in CBuilder.
- [ ] Test resend throttling, failed mail delivery, expired, replaced and replayed links, concurrent confirmation and an intervening OAuth registration. Confirm no account is overwritten.
- [ ] Verify existing Cboard credentials and social login still work. Rehearse rollback with an outstanding CBuilder email.

### Authentication and analytics

Repeat for email, Google, Facebook and Apple with opt-in, opt-out and unknown regions.

- [ ] New CBuilder user generates one `sign_up` with the correct method and opaque ID. An existing Cboard user, including a linked social account, generates one `cbuilder_activation`.
- [ ] Two simultaneous logins, multiple tabs, refresh, navigation and subsequent login after acknowledgement produce no additional logical event.
- [ ] Interrupt delivery before dispatch and after dispatch but before acknowledgement. Confirm recovery uses the original ID. Test blocked GTM and API outages without blocking sign-in.
- [ ] Test accept, reject, customize, saved preferences and withdrawal. Confirm default ordering, permitted Google requests and Meta suppression when Ads consent is denied.
- [ ] Inspect GTM Preview, Google Tag Assistant, GA4 DebugView and Meta Test Events. Check payloads and page URLs for identifiers and secrets. Compare vendor counts against API events and document any gaps.

## 8. Decisions needed before launch

| Owner | Decision |
|---|---|
| API / Operations | Identify external consumers of the removed Cboard `url` field. Plan replacement mail for pending registrations and verify trusted QA and production origins. |
| API / CBuilder | Agree on throttling limits, delivery lease duration, pending event retention and retry limits. Validate provider-specific evidence of email ownership. |
| Product | Approve localized verification, confirmation and recovery copy. Decide how social sign-ups record terms acceptance. |
| Marketing | Supply the Google Ads conversion ID and label and Meta Pixel ID. Confirm the first-login conversion definition and reporting window. |
| Legal / Product | Review regional defaults, consent wording, cookie duration, withdrawal behavior, cookieless requests and the cookie policy. |

## 9. Reference

The local branch `archive/cbuilder-server-side-conversions` contains the earlier server-side proposal. Review delivery and deduplication rules per vendor before adding server-side conversions.
