# CBuilder Sign-up & GTM Tracking — Implementation Plan

**Status:** Proposed · **Date:** 2026-12-22 · **Branch:** `feat/cbuilder-signup` (cboard-api)
**Repos:** `cboard-api`, `cboard-ai-builder` (CBuilder), GTM container `GTM-5NPJBLKN`

---

## 1. Problem

CBuilder has no sign-up of its own. The "Sign up" button (`getCboardSignupURL()` in
`cboard-ai-builder/src/app/[locale]/signin/AuthSection/action.ts`) sends visitors to
`app.cboard.io/login-signup`. The account is created and confirmed inside Cboard, and the activation email
links to Cboard: the API only allows Cboard origins (`api/controllers/user.js`, `createUser`).

Because of this, CBuilder never sees a sign-up finish, so the GTM `sign_up` tag can't fire reliably.

## 2. Goals

1. CBuilder gets a **dedicated sign-up**, backed by new `cboard-api` endpoints.
2. GTM receives a **reliable, deduplicated** event for every new CBuilder account (`sign_up`).
3. We can measure **existing Cboard users who start using CBuilder** (`cbuilder_activation`), separately from new
   sign-ups.
4. GA4, Google Ads and Meta Pixel fire from those events, under **Google Consent Mode v2**.

**Out of scope:** email verification for CBuilder accounts (possible follow-up), and server-side conversion APIs (Meta CAPI,
GA4 Measurement Protocol). The event IDs are designed so these can be added later without double counting.

## 3. Decisions

| # | Topic | Decision |
|---|---|---|
| D1 | Who calls the API | **Server-to-server only.** CBuilder's Next.js server calls `/cbuilder/*` with `INTERNAL_API_KEY`, the same pattern as the existing `/login/oauth/{provider}`. |
| D2 | Email verification | **Account is created immediately.** No blocking verification step. |
| D3 | Email already exists in Cboard | Sign-up returns **409 `CBOARD_ACCOUNT_EXISTS`**; the user logs in with their Cboard account. Their first CBuilder login fires **`cbuilder_activation`**, not `sign_up`. |
| D4 | Event delivery to the browser | A **one-time `pendingAnalyticsEvent` in the NextAuth session**, pushed to the dataLayer and then cleared. |
| D5 | Sign-up form | **Same fields and rules as Cboard's form** (`cboard/src/components/Account/SignUp`): name, email, password, password confirmation, terms checkbox. |
| D6 | Tags | **GA4 + Google Ads + Meta Pixel.** |
| D7 | Consent | **Consent Mode v2 with our own banner.** Defaults to *denied* in the EEA, UK and Switzerland, and *granted* elsewhere (with an opt-out). |

## 4. How it works

### The core rule

> **The first login through CBuilder records `cbuilderActivatedAt` once and tells CBuilder which event to fire.**

| Situation at first CBuilder login | Event |
|---|---|
| Account was created by CBuilder (`signupSource: 'cbuilder'`) | `sign_up` |
| Account already existed in Cboard | `cbuilder_activation` |
| Any later login | none |

Sign-up only creates the account. The event always comes from that first login, so email, Google, Facebook and Apple all
go through the same check. The API sets the date with a single atomic update (`findOneAndUpdate` with
`cbuilderActivatedAt: { $exists: false }`), so two logins at the same moment still produce only one event.

### Flow

```
Visitor ──▶ CBuilder /signup form
              │  server action
              ▼
        POST /cbuilder/user  (internal key)  ──▶  creates user, signupSource='cbuilder'
              │  201
              ▼
        signIn('credentials')  ──▶  POST /cbuilder/login (internal key)
                                        │  first CBuilder login → sets cbuilderActivatedAt
                                        ▼
                                   { token, ..., cbuilder: { event, method, eventId } }
              │
        NextAuth jwt()  → token.pendingAnalyticsEvent
        NextAuth session() → session.pendingAnalyticsEvent
              │
        <AnalyticsEventBridge/> (browser)
              │  sendGTMEvent({ event, method, event_id }) → update() clears it
              ▼
        GTM-5NPJBLKN  → GA4 / Google Ads / Meta Pixel (subject to consent)
```

Google, Facebook and Apple sign-in work the same way: NextAuth's `jwt()` already calls `/login/oauth/{provider}`,
which returns the same `cbuilder` field.

## 5. Work breakdown

### 5.1 cboard-api

**A1. User model** (`api/models/User.js`)
- Add `signupSource: String` (`'cbuilder'` or empty), `cbuilderActivatedAt: Date` and `termsAcceptedAt: Date`.
- Add an index on `cbuilderActivatedAt` (sparse), for reporting.

**A2. `POST /cbuilder/user`**: new controller `api/controllers/cbuilder.js`, plus a route in `api/swagger/swagger.yaml`
- Requires `Authorization: Bearer <INTERNAL_API_KEY>`; reuse `hasValidInternalApiKey`, moved to a shared helper.
- Body: `name`, `email`, `password`, `isTermsAccepted`, `locale` (optional, from the `APP_LANGS` enum).
- `400` if a field is missing, the email is invalid, or `isTermsAccepted !== true`.
- `409 { code: 'CBOARD_ACCOUNT_EXISTS' }` if a confirmed user already has that email.
- Pending (unverified) Cboard sign-up with the same email: delete the pending record and continue (see §8, Q1).
- Creates the user **directly**, without the `nev` pending-account step, with `signupSource: 'cbuilder'`,
  `termsAcceptedAt: now` and `isFirstLogin: true`. Passwords are hashed exactly as in the existing flow.
- Returns `201 { success: 1, id }`. No token, because the login step issues it.

**A3. `POST /cbuilder/login`**
- Requires the internal key.
- Same authentication as `/user/login` (extract the shared logic, don't copy it).
- After a successful login, applies the core rule (§4) and adds this to the response:
  ```json
  "cbuilder": { "event": "sign_up", "method": "email", "eventId": "sign_up_<userId>" }
  ```
  `cbuilder` is `null` on later logins.

**A4. `/login/oauth/{provider}`** (`proxyOauth` in `api/controllers/user.js`)
- New accounts created here get `signupSource: 'cbuilder'`. This endpoint is only used by CBuilder; confirm before merging.
- Applies the core rule and returns the same `cbuilder` field. `method` is `google`, `facebook` or `apple`.
- Linking a social account to an existing email account doesn't count as a new account.

**A5. Swagger and tests** (`test/controllers/cbuilder.js`)
- Sign-up: success; duplicate email returns 409; terms not accepted returns 400; missing or wrong internal key returns 401/403.
- Login: the first login of a CBuilder-created user returns `sign_up`; the first login of an existing Cboard user returns
  `cbuilder_activation`; the second login returns `cbuilder: null`.
- OAuth: the same three cases for a new account and an existing one.
- Concurrency: two parallel first logins produce exactly one non-null `cbuilder`.
- `toJSON` doesn't expose `signupSource`, `cbuilderActivatedAt` or `termsAcceptedAt` to other clients, unless a client needs them.

**Known effect at launch: no backfill.** Existing users aren't backfilled, so people who already use CBuilder have no
`cbuilderActivatedAt`. Each of them fires **one `cbuilder_activation` on their first login after launch**. `sign_up`
isn't affected. To keep reports readable:
- Add a launch-date annotation in GA4, and note the date for the Meta and Ads reports.
- Read `cbuilder_activation` from the launch date plus about 30 days (the typical CBuilder return cycle). Treat the launch
  spike as "existing CBuilder users re-identified", not new adoption.
- Only `sign_up` is a Google Ads conversion, so the spike doesn't affect bidding. Keep `CBuilderActivation` out of Meta
  campaign optimization during that window.

### 5.2 CBuilder (`cboard-ai-builder`)

**B1. API client** (`src/lib/cboard-api/auth.ts`)
- `credentialsLogin` calls `cbuilder/login` with the internal key.
- New `cbuilderSignup(data)` calls `cbuilder/user` and turns the 409 into a typed `ACCOUNT_EXISTS` error.
- Add `cbuilder?: { event: 'sign_up' | 'cbuilder_activation'; method: string; eventId: string } | null` to the `User`
  type.

**B2. Sign-up page** (`src/app/[locale]/signup/`)
- Fields and validation as in Cboard: name (required), email (required, valid), password and confirmation (required, must
  match), terms checkbox (required) linking to `cboard.io/terms-of-use` and `cboard.io/privacy`.
- A server action calls `cbuilderSignup`, sending `locale` from the route. On success, the client calls
  `signIn('credentials', { email, password, callbackUrl })`.
- On a 409: "You already have a Cboard account — log in", linking to `/signin` with the email pre-filled.
- Replace `getCboardSignupURL()` and its callers with a link to `/signup`.
- Add translations to `src/intl/dictionaries/*`.

**B3. NextAuth** (`src/lib/next-auth/config.ts`, `next-auth.d.ts`)
- `jwt()`: on sign-in, copy `user.cbuilder` (credentials) or `oauthResponse.cbuilder` (OAuth) into
  `token.pendingAnalyticsEvent`. When `trigger === 'update'` and `session.clearAnalyticsEvent` is set, delete it.
- `session()`: expose `session.pendingAnalyticsEvent`.
- Don't add it to `PICK_KEYS` or `cboard_user`; keep it separate.

**B4. `<AnalyticsEventBridge />`** (client component, mounted in `src/app/[locale]/layout.tsx`)
- Reads `useSession()`. If a `pendingAnalyticsEvent` exists, calls
  `sendGTMEvent({ event, method, event_id: eventId })`, then `update({ clearAnalyticsEvent: true })`.
- Uses a `useRef` guard so React Strict Mode or re-renders can't push it twice.
- Make sure a `SessionProvider` wraps the layout; add one if it doesn't already.

**B5. Consent Mode v2**
- **Default script.** An inline `<script>` in `layout.tsx` that runs before `<GoogleTagManager>`:
  ```js
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  // Denied in EEA + UK + CH
  gtag('consent', 'default', {
    ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied',
    analytics_storage: 'denied', wait_for_update: 500,
    region: ['AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IS','IE','IT','LV','LI','LT','LU',
             'MT','NL','NO','PL','PT','RO','SK','SI','ES','SE','GB','CH']
  });
  // Granted elsewhere
  gtag('consent', 'default', {
    ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted', analytics_storage: 'granted'
  });
  // Re-apply a saved choice from the cb_consent cookie, if any
  ```
- **Banner** (`src/components/ConsentBanner/`) with three options:
  - **Accept all**
  - **Reject all**
  - **Customize**, with Analytics (`analytics_storage`) and Ads (`ad_storage`, `ad_user_data`, `ad_personalization`) toggles.

  Behaviour:
  - Saves the choice in a first-party `cb_consent` cookie (12 months) and calls `gtag('consent', 'update', …)`.
  - In the EEA, UK and Switzerland it shows until the visitor chooses. Elsewhere it appears as a dismissible notice with an opt-out.

  Region detection: use the `x-vercel-ip-country` header, the CDN's country header, or a lightweight API that returns the country; the API already has `findIpLocation`.
- Add a **"Cookie settings"** link to the footer so visitors can reopen the banner.
- Translate everything with next-intl.

### 5.3 GTM container `GTM-5NPJBLKN`

| Type | Name | Configuration |
|---|---|---|
| Variable | `DLV - event_id` | Data Layer Variable `event_id` |
| Variable | `DLV - method` | Data Layer Variable `method` |
| Trigger | `CE - sign_up` | Custom Event `sign_up` |
| Trigger | `CE - cbuilder_activation` | Custom Event `cbuilder_activation` |
| Tag | `GA4 - sign_up` | GA4 Event `sign_up`, param `method = {{DLV - method}}` |
| Tag | `GA4 - cbuilder_activation` | GA4 Event `cbuilder_activation`, param `method` |
| Tag | `Ads - Conversion Linker` | All Pages |
| Tag | `Ads - Sign-up conversion` | Trigger `CE - sign_up`, Transaction ID `{{DLV - event_id}}` (conversion ID and label from the Ads account) |
| Tag | `Meta - Base Pixel` | All Pages; **additional consent required: `ad_storage`** |
| Tag | `Meta - CompleteRegistration` | `fbq('track','CompleteRegistration',{method},{eventID: event_id})`; consent `ad_storage` |
| Tag | `Meta - CBuilderActivation` | `fbq('trackCustom','CBuilderActivation',{method},{eventID: event_id})`; consent `ad_storage` |

- In GA4, mark `sign_up` and `cbuilder_activation` as **key events**.
- Turn on **Consent Overview** in the container settings. GA4 and Ads tags have built-in consent checks; Meta tags need
  the additional-consent setting shown above.
- When consent is denied, GA4 and Ads send cookieless pings that Google uses for conversion modeling, and Meta doesn't fire.

### 5.4 dataLayer contract

```js
{ event: 'sign_up',             method: 'email' | 'google' | 'facebook' | 'apple', event_id: 'sign_up_<userId>' }
{ event: 'cbuilder_activation', method: 'email' | 'google' | 'facebook' | 'apple', event_id: 'cbuilder_activation_<userId>' }
```

No personal data (no email, name or user ID in clear) goes into the dataLayer. `event_id` contains the Mongo ID,
which is not personal data on its own. Hash it if the team prefers.

## 6. Rollout

| Step | What | Gate |
|---|---|---|
| 1 | Deploy **cboard-api** (A1–A5). The new endpoints and fields are additions, so current clients aren't affected. | Tests green on QA |
| 2 | Deploy **CBuilder** to QA (B1–B5). | Section 7 checklist passes on QA |
| 3 | Publish **GTM** changes in a QA workspace or environment first, then prod. | GTM Preview verified |
| 4 | Deploy CBuilder to prod and publish the GTM version. Add the launch annotation in GA4 (see the note after A5). | Monitor for 48 h |

**Rollback:** reverting CBuilder brings the old login back (cboard-api stays backward compatible), and GTM can go back to the
previous version.

## 7. QA checklist

For each method (email, Google, Facebook, Apple), test two regions: EU (VPN) and non-EU.

- [ ] New account → `sign_up` fires **once**, with the correct `method` and `event_id`.
- [ ] Refresh or navigate after sign-up → no second `sign_up`.
- [ ] Log out and back in → no event.
- [ ] Sign up with an existing Cboard email → 409 message → log in → `cbuilder_activation` fires once.
- [ ] A user who used CBuilder before launch logs in → `cbuilder_activation` fires once (expected, no backfill), and never again.
- [ ] EU, consent rejected → GA4 and Ads send cookieless pings and Meta doesn't fire. Accepted → all tags fire.
- [ ] Non-EU → tags fire by default, and "Reject" in the banner stops Meta, GA4 and Ads cookies.
- [ ] GA4 DebugView, Meta Events Manager → Test Events, and Google Tag Assistant all show the expected events.
- [ ] No personal data in the dataLayer (check in GTM Preview).

## 8. Open questions

| # | Question | Proposed answer | Owner |
|---|---|---|---|
| Q1 | An email has a **pending, unverified** Cboard sign-up. What should `/cbuilder/user` do? | Delete the pending record and create the confirmed account. | API team |
| Q2 | Send a welcome email to new CBuilder accounts? | Yes, a simple welcome email with no verification link for now. | Product |
| Q3 | Optional email verification later (e.g. before sharing or publishing)? | Follow-up ticket. | Product |
| Q4 | Google Ads conversion ID and label, and Meta Pixel ID for CBuilder. | Provide them from the ads accounts. | Marketing |
| Q5 | Legal review of the banner text and cookie policy. | Before step 4 of the rollout. | Legal / Product |
| Q6 | Is `/login/oauth/{provider}` used by any client other than CBuilder? | Confirm; if not, A4 is safe as written. | API team |

## 9. Notes

- An earlier, server-side-only approach (GA4 Measurement Protocol plus Meta CAPI from the API) is kept, for reference only, on the local branch
  `archive/cbuilder-server-side-conversions`. It can be layered on top of this plan later; the `event_id` format already
  supports deduplication.
- The Cboard activation-link allowlist (`createUser`) still omits CBuilder, but that no longer affects CBuilder,
  because CBuilder doesn't use the Cboard sign-up any more.
