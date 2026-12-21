# Manifest atomicity (saving-safety fix, 21 Dec 2026, local only)

Problem: `saveEntities` BatchWrote entity rows and deletes in place, then
switched the manifest with a version condition. BatchWrite is not atomic
across batches, so a crashed save, or a concurrent save that later lost
the manifest condition, could already have mutated/deleted rows the old
manifest pointed at. Readers could see a half-saved mix.

Fix (`src/lambda.js`, no API/schema/table change):
1. Each save writes all items to a fresh unique generation:
   `SK = GEN#<uuid>#<logical SK>`, with `genId/origPK/origSK` on the row.
2. The manifest is then switched in one conditional Put
   (`version = expected`, or `attribute_not_exists` on create),
   format `gen-v1`, listing only the new generation keys + checksum.
3. Deletions are honoured by absence from the new manifest. Old
   generation rows are deleted best-effort after the switch; a failed or
   losing save deletes its own generation best-effort. Anything left
   (e.g. Lambda death mid-save) is unreferenced and ignored on load.
4. Load restores logical PK/SK, and for `gen-v1` manifests verifies the
   checksum over logical items, refusing half-saved state. Legacy
   manifests/rows load unchanged and migrate on the next save, so
   rollback is a code revert.

Known limit: generation rows carry the same GSI attributes, so an orphan
generation left by a hard crash can appear in GSI queries until cleaned;
entity GSI reads are not wired into the API yet, and manifest load is
unaffected. A periodic orphan sweep can be added before Mehndi traffic.

Tests: `test/manifest-atomicity.test.js` (fake DynamoDB): round-trip +
delete, midway BatchWrite failure keeps old version, concurrent saves
one-wins/no-mix, legacy migration, checksum tamper refusal, duplicate
keys rejected. Full suite 280/280.

Status: local only. No commit, no deploy, Mehndi stays OFF.

Orphan sweep: hourly scheduled job deletes unreferenced GEN# rows older
than 1 hour (genSavedAt); fresh/in-flight generations are kept.
