import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
const recovery = readFileSync(new URL('../assets/recovery.js', import.meta.url), 'utf8');
const copy = value => JSON.parse(JSON.stringify(value));
function load(source, names, globals = {}, indent = 4) {
  const ctx = vm.createContext({console, Date, Blob, Response, CompressionStream, DecompressionStream,
    btoa, atob, Uint8Array, ...globals});
  const pad = ' '.repeat(indent);
  for (const name of names) {
    const match = new RegExp(`^${pad}(?:async )?function ${name}\\(`, 'm').exec(source);
    assert.ok(match, name);
    vm.runInContext(source.slice(match.index, source.indexOf(`\n${pad}}`, match.index) + indent + 2), ctx);
  }
  return ctx;
}
function largeAttendance() {
  const week = {id: 'w', name: 'Current', activities: Array.from({length: 12}, (_, i) => ({
    id: `act_${i}`, name: `Boss ${i}`, attendanceImage: 'data:image/webp;base64,' + 'A'.repeat(450000)
  })), members: [{id: 'm', name: 'Member', records: {act_0: true}}]};
  return {activeWeekId: 'w', weeks: [week], activities: week.activities, members: week.members, version: 641};
}

test('large photo attendance checkpoints fit browser quota and keep pending checks across refresh', () => {
  const state = largeAttendance(), baseline = copy(state), storage = new Map();
  state.weeks[0].members[0].records.act_1 = true;
  assert.ok(JSON.stringify(state).length > 10 * 1024 * 1024);
  const ctx = load(app, ['cloneRealtimeValue', 'mergeRealtimeChanges', 'getAttendanceSyncData', 'cacheAttendanceSyncState'], {
    attendanceState: state, attendanceSyncBase: baseline,
    STORAGE_ATTENDANCE_KEY: 'attendance', STORAGE_ATTENDANCE_SYNC_BASE_KEY: 'base',
    localStorage: {setItem(key, value) {
      const next = new Map(storage).set(key, value);
      assert.ok([...next.values()].reduce((sum, text) => sum + text.length * 2, 0) < 5 * 1024 * 1024, 'localStorage quota');
      storage.set(key, value);
    }}
  });
  ctx.cacheAttendanceSyncState();
  const local = ctx.getAttendanceSyncData(JSON.parse(storage.get('attendance')));
  const base = ctx.getAttendanceSyncData(JSON.parse(storage.get('base')));
  const remote = ctx.getAttendanceSyncData(baseline);
  remote.weeks[0].members[0].records.act_2 = true;
  const merged = copy(ctx.mergeRealtimeChanges(base, local, remote));
  assert.deepEqual(merged.weeks[0].members[0].records, {act_0: true, act_1: true, act_2: true});
  assert.equal(merged.weeks[0].activities[0].attendanceImage, baseline.weeks[0].activities[0].attendanceImage);
  assert.equal(state.weeks[0].activities[0].attendanceImage, baseline.weeks[0].activities[0].attendanceImage);
});

test('large recovery payload stays below Firebase string limit and restores all photos and checks', async () => {
  const state = largeAttendance();
  const ctx = load(recovery, ['archivePayload', 'encodePayload', 'decodePayload'], {}, 2);
  const canonical = ctx.archivePayload('attendance', state);
  assert.equal(canonical.activities, undefined);
  const payload = await ctx.encodePayload(canonical);
  assert.ok(Buffer.byteLength(payload, 'utf8') < 10 * 1024 * 1024);
  assert.deepEqual(copy(await ctx.decodePayload(payload)), copy(canonical));
  assert.deepEqual(copy(await ctx.decodePayload(JSON.stringify(state))), state, 'old archives remain readable');
});

test('pending member deletion remains deleted after refresh and a stale admin edit', () => {
  const baseline = largeAttendance();
  baseline.weeks[0].members.push({id: 'duplicate-name', name: 'Member', records: {}});
  baseline.weeks.push({id: 'previous', members: [{id: 'm', name: 'Member', records: {act_0: true}}], activities: []});
  const state = copy(baseline), storage = new Map();
  const ctx = load(app, ['cloneRealtimeValue', 'mergeRealtimeChanges', 'getAttendanceSyncData', 'cacheAttendanceSyncState', 'deleteAttendanceMember'], {
    attendanceState: state, attendanceSyncBase: baseline, isAdmin: () => true,
    STORAGE_ATTENDANCE_KEY: 'attendance', STORAGE_ATTENDANCE_SYNC_BASE_KEY: 'base',
    localStorage: {setItem: (key, value) => storage.set(key, value)},
    saveAttendanceState() {ctx.cacheAttendanceSyncState();},
    closeAttendanceMemberModal() {}, renderAttendanceTable() {}, showToast() {}
  });
  ctx.deleteAttendanceMember('m', 'w');
  const cached = JSON.parse(storage.get('attendance'));
  const base = JSON.parse(storage.get('base'));
  const remote = copy(baseline);
  remote.weeks[0].members[0].name = 'Stale concurrent edit';
  const merged = copy(ctx.mergeRealtimeChanges(ctx.getAttendanceSyncData(base), ctx.getAttendanceSyncData(cached), ctx.getAttendanceSyncData(remote)));
  assert.deepEqual(merged.weeks[0].members.map(member => member.id), ['duplicate-name']);
  assert.equal(merged.weeks[1].members[0].id, 'm');
  // A stale admin must also preserve the deletion when their write arrives later.
  const late = copy(ctx.mergeRealtimeChanges(ctx.getAttendanceSyncData(baseline), ctx.getAttendanceSyncData(remote), merged));
  assert.deepEqual(late.weeks[0].members.map(member => member.id), ['duplicate-name']);
});

test('attendance transaction writes canonical weeks and preserves changes made while saving', async () => {
  const baseline = {activeWeekId: 'w', weeks: [{id: 'w', activities: [{id: 'act_0'}, {id: 'act_1'}], members: [{id: 'm', records: {}}]}]};
  const state = copy(baseline); state.weeks[0].members[0].records.act_0 = true;
  let complete, written, database = copy(baseline);
  const ctx = load(app, ['cloneRealtimeValue', 'mergeRealtimeChanges', 'getAttendanceSyncData', 'updateAttendanceSyncStatus', 'pushAttendanceToFirebase'], {
    attendanceState: state, attendanceSyncBase: baseline, CLIENT_ID: 'test',
    attendanceRemotePermissionDenied: false, attendanceRemoteSaveInFlight: false,
    attendanceRemoteStateReady: true, attendanceFirebaseMigrationInFlight: false,
    attendanceSyncGeneration: 1, attendancePendingRemoteSave: false, attendanceDeferredRemoteData: null,
    isAdmin: () => true, getDefaultAttendanceServerId: () => 's1',
    normalizeAttendanceState(value) {const week = value.weeks[0]; return {...value, activities: week.activities, members: week.members};},
    attendanceDbRef: {transaction(update) {
      written = copy(update(database));
      const next = copy(written);
      return new Promise(resolve => { complete = () => {
        database = next;
        resolve({committed: true, snapshot: {val: () => next}});
      }; });
    }},
    applyAttendanceRemoteData(confirmed, local) {
      ctx.attendanceState = ctx.mergeRealtimeChanges(local, ctx.attendanceState, confirmed);
      ctx.attendanceSyncBase = ctx.getAttendanceSyncData(confirmed);
    },
    handleAttendanceSyncError(error) {throw error;}
  });
  const first = ctx.pushAttendanceToFirebase();
  assert.equal(written.activities, undefined);
  assert.equal(written.members, undefined);
  ctx.attendanceState.weeks[0].members[0].records.act_1 = true;
  complete(); await first;
  // The acknowledgement starts the next transaction for the second checkbox.
  assert.deepEqual(written.weeks[0].members[0].records, {act_0: true, act_1: true});
  complete(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(copy(ctx.attendanceSyncBase.weeks[0].members[0].records), {act_0: true, act_1: true});
});
