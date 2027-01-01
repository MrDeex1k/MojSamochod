# Native UI and workspace performance

This document describes the query benchmark, the manual native smoke scenario, and the performance
checks that are still open.

## Query benchmark

Run from the repository root:

```sh
nub --node scripts/benchmark-workspace.mjs > /tmp/workspace-benchmark.json
```

The script applies real migrations to host SQLite, creates 100/1,000/10,000 synthetic history,
document and fuel records, warms each query, then records 15 repetitions. History/document notes
contain 1,000 characters. Every document references a distinct history record, deliberately testing
the worst relation count. Relation batches contain at most 900 IDs plus the vehicle parameter,
below SQLite's conservative 999-variable limit. This replaced the first 200-ID implementation after
measurement showed excessive query overhead at 10,000 relations.

Timings vary with host load. On 3 October 2026 these exact payload sizes were recorded before and
after the paging change, and they are more reliable than extrapolated mobile timings:

| 10,000-record scenario                    |                                  Before |                                                     After |
| ----------------------------------------- | --------------------------------------: | --------------------------------------------------------: |
| Attachments for the first 50 history rows | 12,770,001 bytes / 10,000 document rows |                                   2,251 bytes / 50 counts |
| All related entry labels                  |         14,430,001 bytes / full history |         1,670,001 bytes / minimal projections, 12 queries |
| Opening the relation selector             |                   Full history as above |                           8,518 bytes / 51 projected rows |
| Fuel list plus complete summary input     |                         4,137,774 bytes | 20,986-byte first page + 2,307,774-byte global projection |

The main fuel benefit is bounded list materialization, not CPU time.
The script measures SQL execution and row transfer; serialized JSON size is a comparison metric,
not measured JS heap. It excludes native bridge costs, domain mapping, consumption calculation,
rendering and TTI. Documents themselves and the complete fuel summary remain linear in data size.
The history-mutation regression separately asserts that saving does not reread loaded history pages.

## Repeating native smoke tests

Use only a separate QA identifier and synthetic data. Build with `MOJE_AUTO_NATIVE_QA=1`, following
the [SDK 58 build instructions](./sdk58-migration.md). Keep the tested JS and native binaries aligned.

1. Create a vehicle with a 60 l tank. Visit every native tab, Documents and Settings. Return using
   native back gestures/buttons. Check list position after visiting a detail.
2. Add a repair, type a cost with the locale's decimal separator, open date/time controls, and save
   with the keyboard visible. Reopen, edit, try to dismiss, keep editing, then discard. Confirm the
   saved record is unchanged. Confirm deletion requires a second, destructive confirmation.
3. Add full/partial fuel records around a complete interval. Verify the list and global average;
   repeat with more than 50 records and load the next page.
4. Preview a synthetic PDF, edit its metadata, search for a related repair, select it and save.
   Reopen to confirm the association. Cancel file replacement without losing the original.
5. Add a deadline, toggle independent offsets, save, then exercise the optional system permission
   flow. Check the permission status and upcoming/overdue summary after returning to Vehicle.
6. Repeat on both phone platforms and both tablet platforms. Rotate while a draft is dirty and
   while a detail is selected. Narrow the actual app window where supported; do not substitute
   device size for measured content width.
7. Repeat with large text, Reduce Motion, Reduce Transparency and increased contrast. Traverse
   the form using VoiceOver/TalkBack and verify spoken values, selection, focus containment and
   focus restoration after menus. Inspect accessibility layout before adjusting text dimensions.

## Release performance acceptance

No release frame-rate or startup measurement exists yet. Debug samples from emulators showed poor
frame health and do not describe the release UI.

To close performance acceptance, compare the pre-change snapshot and this implementation on the
same physical devices, release build configuration and synthetic datasets (100/1,000/10,000 rows).
Stop other emulators and development workloads; use the same refresh rate and thermal conditions.
Measure cold launch until the first interactive list, tab changes, a fixed scroll sequence,
cost typing, save after loading ten history pages, and a PDF near the supported size limit.
Record median/p95 startup and action times, frame deadlines and peak/settled memory. Use Android
Perfetto/Simpleperf or iOS Instruments for native CPU; use a separate profiling build with React
DevTools for commits. Do not mix profiling overhead with release frame timing.

For an Android QA frame window, reset immediately before the scenario:

```sh
adb -s <qa-serial> shell dumpsys gfxinfo dev.mojeauto.qa reset
# Perform the same scripted native scenario, without hot reloads or rebuilds.
agent-device perf frames --session <qa-session> --json
agent-device perf memory sample --session <qa-session> --json
```

`perf frames` resets its collection after reading. Command round-trip duration is not TTI.
