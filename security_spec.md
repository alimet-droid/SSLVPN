# Security Specification — FortiQuick Firestore Rules

## 1. Data Invariants
1. **Strict Ownership Isolation**: Every document in `/vpn_profiles/{profileId}` and `/connection_logs/{logId}` has an immutable `ownerId` that strictly matches `request.auth.uid`. No user may read, list, update, or delete another user's profiles or logs.
2. **Verified Email Mandate**: All create, update, and delete operations require `request.auth != null && request.auth.token.email_verified == true`.
3. **Referential Integrity on Logs**: Creating a `/connection_logs/{logId}` entry requires that `/vpn_profiles/{profileId}` exists and belongs to `request.auth.uid`.
4. **Immutable Audit Trail**: Documents in `/connection_logs/{logId}` are append-only (`allow update: if false;`) and can only be read or deleted by their owner.
5. **No Secret Storage & Shadow Field Rejection**: Exact `hasAll` / `hasOnly` key allowlists reject undeclared fields (e.g., `password`, `isAdmin`, `role`).
6. **Temporal Integrity**: `createdAt` must equal `request.time` on create and stay immutable on update; `updatedAt` must equal `request.time` on create and update.
7. **Bounded Strings, Ports & Arrays**: `autoTriggerApps` is capped at `<= 10` elements with first-element type & length validation; ports are strictly integers `1..65535`; all document IDs match `^[a-zA-Z0-9_\-]+$` (`<= 128` chars).

## 2. The "Dirty Dozen" Attack Payloads
1. **Unauthenticated Profile Create**: Creating `/vpn_profiles/p1` with `auth == null` -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: Creating `/vpn_profiles/p1` with `email_verified: false` -> `PERMISSION_DENIED`.
3. **Identity Spoofing**: Creating `/vpn_profiles/p1` with `ownerId: "victim-uid"` as `"attacker-uid"` -> `PERMISSION_DENIED`.
4. **Cross-Tenant Read**: Reading `/vpn_profiles/victim-p1` as `"attacker-uid"` -> `PERMISSION_DENIED`.
5. **Blanket List Scraping**: Listing `/vpn_profiles` without `where('ownerId', '==', uid)` -> `PERMISSION_DENIED`.
6. **Shadow / Password Field Injection**: Creating `/vpn_profiles/p1` with extra field `password: "secret"` or `isAdmin: true` -> `PERMISSION_DENIED`.
7. **ID Poisoning**: Creating `/vpn_profiles/bad$id/..` or 200-char ID -> `PERMISSION_DENIED`.
8. **Immutable Field Tampering**: Updating `ownerId` or `createdAt` on an existing profile -> `PERMISSION_DENIED`.
9. **Client Timestamp Forgery**: Creating a profile with backdated `createdAt` != `request.time` -> `PERMISSION_DENIED`.
10. **Array Overflow / Value Poisoning**: Updating `autoTriggerApps` with 11 items or non-string element -> `PERMISSION_DENIED`.
11. **Orphaned Connection Log**: Creating `/connection_logs/l1` pointing to a non-existent or foreign `profileId` -> `PERMISSION_DENIED`.
12. **Log Tampering**: Calling `update` on `/connection_logs/l1` to alter `durationSec` or `action` -> `PERMISSION_DENIED`.
