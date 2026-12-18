import {
  Checkpoint,
  CheckpointReport,
  Course,
  OrganizerBackupRecord,
  OrganizerVaultBackup,
  ParticipantBackupRecord,
  ParticipantPublic,
  ParticipantSession,
  SessionStatus,
  SyncStatus,
} from '../types';

const IDB_NAME = 'baraka_adventure_offline_db';
const IDB_VERSION = 2;
const STORE_REPORTS = 'checkpoint_reports';
const STORE_SESSION_STATE = 'participant_session_state';
const LS_FALLBACK_REPORTS_KEY = 'baraka_offline_reports_backup_v1';
const LS_PARTICIPANT_STATE_KEY = 'baraka_participant_state_v2';

export interface PersistedParticipantState {
  token: string | null;
  participant: ParticipantPublic | null;
  participantBackup?: ParticipantBackupRecord | null;
  activeCourse: Course | null;
  activeSession: ParticipantSession | null;
  simulatedOffline: boolean;
}

export function createUniqueReportId(prefix = 'rep'): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).substring(2, 10)}`;
  return `${prefix}-${randomPart}`;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB tidak tersedia di lingkungan ini.'));
      return;
    }
    const request = indexedDB.open(IDB_NAME, IDB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_REPORTS)) {
        const store = db.createObjectStore(STORE_REPORTS, { keyPath: 'reportId' });
        store.createIndex('sessionId', 'sessionId', { unique: false });
        store.createIndex('syncStatus', 'syncStatus', { unique: false });
        store.createIndex('measuredAt', 'measuredAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_SESSION_STATE)) {
        db.createObjectStore(STORE_SESSION_STATE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function saveReportsBackupToLocalStorage(reports: CheckpointReport[]): void {
  try {
    localStorage.setItem(LS_FALLBACK_REPORTS_KEY, JSON.stringify(reports));
  } catch {
    // Abaikan jika kuota localStorage penuh
  }
}

function loadReportsBackupFromLocalStorage(): CheckpointReport[] {
  try {
    const raw = localStorage.getItem(LS_FALLBACK_REPORTS_KEY);
    if (!raw) return [];
    return JSON.parse(raw) as CheckpointReport[];
  } catch {
    return [];
  }
}

export async function getLocalReportsForSession(
  sessionId?: string
): Promise<CheckpointReport[]> {
  try {
    const db = await openDatabase();
    return await new Promise<CheckpointReport[]>((resolve, reject) => {
      const tx = db.transaction(STORE_REPORTS, 'readonly');
      const store = tx.objectStore(STORE_REPORTS);
      const req = store.getAll();
      req.onsuccess = () => {
        const all = (req.result as CheckpointReport[]) || [];
        const filtered = sessionId ? all.filter((r) => r.sessionId === sessionId) : all;
        filtered.sort((a, b) => Date.parse(a.measuredAt) - Date.parse(b.measuredAt));
        resolve(filtered);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    const backup = loadReportsBackupFromLocalStorage();
    const filtered = sessionId ? backup.filter((r) => r.sessionId === sessionId) : backup;
    return filtered.sort((a, b) => Date.parse(a.measuredAt) - Date.parse(b.measuredAt));
  }
}

export async function saveReportsLocally(
  reportsToSave: CheckpointReport[]
): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_REPORTS, 'readwrite');
      const store = tx.objectStore(STORE_REPORTS);
      for (const report of reportsToSave) {
        store.put(report);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    const allNow = await getLocalReportsForSession();
    saveReportsBackupToLocalStorage(allNow);
  } catch {
    const existing = loadReportsBackupFromLocalStorage();
    const map = new Map<string, CheckpointReport>();
    for (const item of existing) map.set(item.reportId, item);
    for (const item of reportsToSave) map.set(item.reportId, item);
    saveReportsBackupToLocalStorage(Array.from(map.values()));
  }
}

export function loadPersistedParticipantState(): PersistedParticipantState {
  try {
    const raw = localStorage.getItem(LS_PARTICIPANT_STATE_KEY);
    if (!raw) {
      return {
        token: null,
        participant: null,
        participantBackup: null,
        activeCourse: null,
        activeSession: null,
        simulatedOffline: false,
      };
    }
    return JSON.parse(raw) as PersistedParticipantState;
  } catch {
    return {
      token: null,
      participant: null,
      participantBackup: null,
      activeCourse: null,
      activeSession: null,
      simulatedOffline: false,
    };
  }
}

export async function loadPersistedParticipantStateFromIdbFallback(): Promise<PersistedParticipantState | null> {
  try {
    const db = await openDatabase();
    return await new Promise<PersistedParticipantState | null>((resolve) => {
      const tx = db.transaction(STORE_SESSION_STATE, 'readonly');
      const store = tx.objectStore(STORE_SESSION_STATE);
      const req = store.get('current');
      req.onsuccess = () => {
        if (req.result && req.result.state) {
          resolve(req.result.state as PersistedParticipantState);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export function savePersistedParticipantState(state: PersistedParticipantState): void {
  try {
    localStorage.setItem(LS_PARTICIPANT_STATE_KEY, JSON.stringify(state));
  } catch {
    // Abaikan jika penyimpanan penuh
  }
  // Simpan cadangan lapis kedua di IndexedDB agar tahan terhadap pembersihan localStorage
  openDatabase()
    .then((db) => {
      const tx = db.transaction(STORE_SESSION_STATE, 'readwrite');
      tx.objectStore(STORE_SESSION_STATE).put({
        id: 'current',
        state,
        updatedAt: new Date().toISOString(),
      });
    })
    .catch(() => {
      // Abaikan jika IndexedDB tidak tersedia
    });
}

export function clearPersistedParticipantState(): void {
  try {
    localStorage.removeItem(LS_PARTICIPANT_STATE_KEY);
  } catch {
    // Abaikan
  }
  openDatabase()
    .then((db) => {
      const tx = db.transaction(STORE_SESSION_STATE, 'readwrite');
      tx.objectStore(STORE_SESSION_STATE).delete('current');
    })
    .catch(() => {
      // Abaikan
    });
}

const LS_ORGANIZER_COURSES_BACKUP_KEY = 'baraka_organizer_courses_backup_v1';
const LS_ORGANIZER_VAULT_BACKUP_KEY = 'baraka_organizer_vault_backup_v2';

function createEmptyVaultBackup(): OrganizerVaultBackup {
  return {
    organizers: [],
    deletedOrganizerIds: [],
    courses: [],
    deletedCourseIds: [],
    participants: [],
    deletedParticipantIds: [],
    sessions: [],
    deletedSessionIds: [],
    reports: [],
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Menggabungkan dua snapshot sesi peserta secara monotonik (Monotonic Session Progress Lock):
 * Sesi yang sudah lebih maju (mis. FINISHED, skor lebih tinggi, pos tervalidasi lebih banyak,
 * atau durasi tempuh resmi sudah tercatat) TIDAK AKAN PERNAH mundur ke snapshot lama.
 */
export function mergeSessionMonotonically(
  current: ParticipantSession,
  incoming: ParticipantSession
): ParticipantSession {
  const statusRank = (st: SessionStatus): number => {
    if (st === SessionStatus.FINISHED) return 3;
    if (st === SessionStatus.ACTIVE) return 2;
    return 1;
  };

  const curRank = statusRank(current.status);
  const incRank = statusRank(incoming.status);
  const winningStatus = curRank >= incRank ? current.status : incoming.status;

  // Gabungkan seluruh ID checkpoint yang sudah tervalidasi dengan tetap menjaga urutan kronologis
  const mergedCpIds: string[] = [];
  const primaryCpList =
    (incoming.validatedCheckpointIds?.length || 0) >=
    (current.validatedCheckpointIds?.length || 0)
      ? incoming.validatedCheckpointIds || []
      : current.validatedCheckpointIds || [];
  const secondaryCpList =
    primaryCpList === (incoming.validatedCheckpointIds || [])
      ? current.validatedCheckpointIds || []
      : incoming.validatedCheckpointIds || [];

  for (const cpId of [...primaryCpList, ...secondaryCpList]) {
    if (cpId && !mergedCpIds.includes(cpId)) {
      mergedCpIds.push(cpId);
    }
  }

  // Pilih waktu mulai paling awal yang valid
  const startedAt = (() => {
    if (current.startedAt && incoming.startedAt) {
      const cMs = Date.parse(current.startedAt);
      const iMs = Date.parse(incoming.startedAt);
      if (!Number.isNaN(cMs) && !Number.isNaN(iMs)) {
        return cMs <= iMs ? current.startedAt : incoming.startedAt;
      }
    }
    return incoming.startedAt || current.startedAt;
  })();

  const finishedAt = incoming.finishedAt || current.finishedAt;

  // Durasi resmi: jika sudah FINISHED, utamakan durasi dari snapshot yang berstatus FINISHED
  let durationSeconds: number | undefined;
  if (winningStatus === SessionStatus.FINISHED) {
    if (
      incRank === 3 &&
      typeof incoming.durationSeconds === 'number' &&
      incoming.durationSeconds > 0
    ) {
      durationSeconds = incoming.durationSeconds;
    } else if (
      curRank === 3 &&
      typeof current.durationSeconds === 'number' &&
      current.durationSeconds > 0
    ) {
      durationSeconds = current.durationSeconds;
    } else if (startedAt && finishedAt) {
      const diff = Math.round(
        (Date.parse(finishedAt) - Date.parse(startedAt)) / 1000
      );
      if (!Number.isNaN(diff) && diff >= 0) {
        durationSeconds = diff;
      }
    }
  }
  if (durationSeconds === undefined) {
    const cDur =
      typeof current.durationSeconds === 'number' ? current.durationSeconds : undefined;
    const iDur =
      typeof incoming.durationSeconds === 'number' ? incoming.durationSeconds : undefined;
    if (cDur !== undefined && iDur !== undefined) {
      durationSeconds = Math.max(cDur, iDur);
    } else {
      durationSeconds = iDur ?? cDur;
    }
  }

  const curGross =
    typeof current.grossScore === 'number'
      ? current.grossScore
      : current.totalScore || 0;
  const incGross =
    typeof incoming.grossScore === 'number'
      ? incoming.grossScore
      : incoming.totalScore || 0;
  const grossScore = Math.max(curGross, incGross);

  const curTotal = typeof current.totalScore === 'number' ? current.totalScore : 0;
  const incTotal = typeof incoming.totalScore === 'number' ? incoming.totalScore : 0;
  const mergedIsDnf = Boolean(incoming.isDnf || current.isDnf);
  const totalScore =
    mergedIsDnf && incoming.isDnf && !current.isDnf
      ? incTotal
      : Math.max(curTotal, incTotal);

  const overtimeMinutes = Math.max(
    current.overtimeMinutes || 0,
    incoming.overtimeMinutes || 0
  );
  const penaltyPoints =
    mergedIsDnf && incoming.isDnf && !current.isDnf
      ? Math.max(0, incoming.penaltyPoints || 0)
      : Math.max(current.penaltyPoints || 0, incoming.penaltyPoints || 0);

  // Pilih lokasi terakhir yang paling baru diukur
  const lastLocation = (() => {
    if (current.lastLocation && incoming.lastLocation) {
      const cLocMs = Date.parse(current.lastLocation.measuredAt);
      const iLocMs = Date.parse(incoming.lastLocation.measuredAt);
      if (!Number.isNaN(cLocMs) && !Number.isNaN(iLocMs)) {
        return iLocMs >= cLocMs ? incoming.lastLocation : current.lastLocation;
      }
    }
    return incoming.lastLocation || current.lastLocation;
  })();

  return {
    ...current,
    ...incoming,
    attemptNumber: incoming.attemptNumber || current.attemptNumber || 1,
    status: winningStatus,
    isDnf: mergedIsDnf,
    dnfReason: incoming.dnfReason || current.dnfReason,
    loadedAt: current.loadedAt || incoming.loadedAt,
    startedAt,
    startedReceivedAt: incoming.startedReceivedAt || current.startedReceivedAt,
    finishedAt,
    finishedReceivedAt: incoming.finishedReceivedAt || current.finishedReceivedAt,
    validatedCheckpointIds: mergedCpIds,
    grossScore,
    overtimeMinutes,
    penaltyPoints,
    totalScore,
    durationSeconds,
    lastLocation,
    relayParentTeamName: incoming.relayParentTeamName || current.relayParentTeamName,
    relayParentTeamKey: incoming.relayParentTeamKey || current.relayParentTeamKey,
    relayLegIndex: incoming.relayLegIndex || current.relayLegIndex,
    relayMemberNames:
      incoming.relayMemberNames !== undefined
        ? incoming.relayMemberNames
        : current.relayMemberNames,
    relayOverrideUnlocked: Boolean(
      current.relayOverrideUnlocked || incoming.relayOverrideUnlocked
    ),
    relayOverrideReason: incoming.relayOverrideReason || current.relayOverrideReason,
    relayOverrideAt: incoming.relayOverrideAt || current.relayOverrideAt,
  };
}

let cachedOrganizerVault: OrganizerVaultBackup | null = null;
let vaultLocalStorageFlushTimer: ReturnType<typeof setTimeout> | null = null;

function flushOrganizerVaultToLocalStorageNow(vault: OrganizerVaultBackup): void {
  if (vaultLocalStorageFlushTimer) {
    clearTimeout(vaultLocalStorageFlushTimer);
    vaultLocalStorageFlushTimer = null;
  }
  try {
    localStorage.setItem(LS_ORGANIZER_VAULT_BACKUP_KEY, JSON.stringify(vault));
    localStorage.setItem(
      LS_ORGANIZER_COURSES_BACKUP_KEY,
      JSON.stringify(vault.courses)
    );
  } catch {
    // Abaikan jika penyimpanan penuh
  }
}

function schedulePersistOrganizerVaultToLocalStorage(
  vault: OrganizerVaultBackup,
  immediate = false
): void {
  cachedOrganizerVault = vault;
  if (immediate) {
    flushOrganizerVaultToLocalStorageNow(vault);
    return;
  }
  if (vaultLocalStorageFlushTimer) {
    return;
  }
  vaultLocalStorageFlushTimer = setTimeout(() => {
    vaultLocalStorageFlushTimer = null;
    if (cachedOrganizerVault) {
      flushOrganizerVaultToLocalStorageNow(cachedOrganizerVault);
    }
  }, 2200);
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    if (vaultLocalStorageFlushTimer && cachedOrganizerVault) {
      flushOrganizerVaultToLocalStorageNow(cachedOrganizerVault);
    }
  });
}

/**
 * Membaca seluruh cadangan Vault di perangkat (Organizers, Courses, Participants, Sessions, Reports)
 * serta memigrasikan cadangan Course versi lama jika ada.
 * Dilengkapi in-memory cache agar tidak memicu JSON.parse besar di main thread setiap 6 detik.
 */
export function loadOrganizerVaultBackup(): OrganizerVaultBackup {
  if (cachedOrganizerVault) {
    return cachedOrganizerVault;
  }
  const legacyCourses = (() => {
    try {
      const raw = localStorage.getItem(LS_ORGANIZER_COURSES_BACKUP_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as Course[]) : [];
    } catch {
      return [];
    }
  })();

  try {
    const rawVault = localStorage.getItem(LS_ORGANIZER_VAULT_BACKUP_KEY);
    if (!rawVault) {
      const initialVault = {
        ...createEmptyVaultBackup(),
        courses: legacyCourses,
      };
      cachedOrganizerVault = initialVault;
      return initialVault;
    }
    const parsed = JSON.parse(rawVault) as Partial<OrganizerVaultBackup>;
    const deletedCourseIds = Array.isArray(parsed.deletedCourseIds)
      ? parsed.deletedCourseIds
      : [];
    const deletedCourseSet = new Set(deletedCourseIds);
    const deletedOrganizerIds = Array.isArray(parsed.deletedOrganizerIds)
      ? parsed.deletedOrganizerIds
      : [];
    const deletedOrganizerSet = new Set(deletedOrganizerIds);
    const deletedSessionIds = Array.isArray(parsed.deletedSessionIds)
      ? parsed.deletedSessionIds
      : [];
    const deletedSessionSet = new Set(deletedSessionIds);
    const deletedParticipantIds = Array.isArray(parsed.deletedParticipantIds)
      ? parsed.deletedParticipantIds
      : [];
    const deletedParticipantSet = new Set(deletedParticipantIds);

    const courseMap = new Map<string, Course>();
    for (const c of legacyCourses) {
      if (c && c.id && !deletedCourseSet.has(c.id)) {
        courseMap.set(c.id, c);
      }
    }
    if (Array.isArray(parsed.courses)) {
      for (const c of parsed.courses) {
        if (c && c.id && !deletedCourseSet.has(c.id)) {
          courseMap.set(c.id, c);
        }
      }
    }

    const organizers = Array.isArray(parsed.organizers)
      ? parsed.organizers.filter((o) => o && o.id && !deletedOrganizerSet.has(o.id))
      : [];

    const participants = Array.isArray(parsed.participants)
      ? parsed.participants.filter((p) => p && p.id && !deletedParticipantSet.has(p.id))
      : [];

    const sessions = Array.isArray(parsed.sessions)
      ? parsed.sessions.filter(
          (s) =>
            s &&
            s.id &&
            !deletedCourseSet.has(s.courseId) &&
            !deletedSessionSet.has(s.id) &&
            !deletedParticipantSet.has(s.participantId)
        )
      : [];

    const reports = Array.isArray(parsed.reports)
      ? parsed.reports.filter(
          (r) =>
            r &&
            r.reportId &&
            !deletedCourseSet.has(r.courseId) &&
            !deletedSessionSet.has(r.sessionId) &&
            !deletedParticipantSet.has(r.participantId)
        )
      : [];

    const loadedVault: OrganizerVaultBackup = {
      organizers,
      deletedOrganizerIds,
      courses: Array.from(courseMap.values()),
      deletedCourseIds,
      participants,
      deletedParticipantIds,
      sessions,
      deletedSessionIds,
      reports,
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
    cachedOrganizerVault = loadedVault;
    return loadedVault;
  } catch {
    const fallbackVault = {
      ...createEmptyVaultBackup(),
      courses: legacyCourses,
    };
    cachedOrganizerVault = fallbackVault;
    return fallbackVault;
  }
}

/**
 * Menggabungkan dua Course secara pintar berdasarkan timestamp updatedAt dan tombstone deletedCheckpointIds
 * agar perubahan koordinat Pos (CP), titik Start/Finish, atau penghapusan CP tidak pernah tertimpa data lama.
 */
export function mergeCourseSmart(existing: Course, incoming: Course): Course {
  const deletedCpSet = new Set<string>([
    ...(existing.deletedCheckpointIds || []),
    ...(incoming.deletedCheckpointIds || []),
  ]);

  const existingCourseMs =
    Date.parse(existing.updatedAt || existing.createdAt || '') || 0;
  const incomingCourseMs =
    Date.parse(incoming.updatedAt || incoming.createdAt || '') || 0;
  const incomingCourseIsNewer = incomingCourseMs >= existingCourseMs;

  const baseCourse: Course = incomingCourseIsNewer
    ? { ...existing, ...incoming }
    : { ...incoming, ...existing };

  const cpMap = new Map<string, Checkpoint>();
  for (const cp of existing.checkpoints || []) {
    if (cp && cp.id && !deletedCpSet.has(cp.id)) {
      cpMap.set(cp.id, cp);
    }
  }
  for (const cp of incoming.checkpoints || []) {
    if (cp && cp.id && !deletedCpSet.has(cp.id)) {
      const prevCp = cpMap.get(cp.id);
      if (!prevCp) {
        cpMap.set(cp.id, cp);
      } else {
        const prevCpMs =
          Date.parse(prevCp.updatedAt || existing.updatedAt || '') || 0;
        const incCpMs =
          Date.parse(cp.updatedAt || incoming.updatedAt || '') || 0;
        if (incCpMs >= prevCpMs) {
          cpMap.set(cp.id, { ...prevCp, ...cp });
        } else {
          cpMap.set(cp.id, { ...cp, ...prevCp });
        }
      }
    }
  }

  const mergedCps = Array.from(cpMap.values())
    .sort((a, b) => a.orderIndex - b.orderIndex)
    .map((cp, idx) => ({ ...cp, orderIndex: idx + 1 }));

  return {
    ...baseCourse,
    checkpoints: mergedCps,
    deletedCheckpointIds: Array.from(deletedCpSet),
  };
}

/**
 * SMART MERGE (Gabung berdasarkan ID, BUKAN Timpa!):
 * Ketika berganti login antara Superadmin dan Organizer di perangkat yang sama,
 * data cadangan keduanya saling melengkapi dan tidak saling menghapus.
 */
export function mergeAndSaveOrganizerVaultBackup(
  incoming: Partial<OrganizerVaultBackup>
): OrganizerVaultBackup {
  const current = loadOrganizerVaultBackup();

  const deletedOrganizerSet = new Set<string>([
    ...current.deletedOrganizerIds,
    ...(incoming.deletedOrganizerIds || []),
  ]);
  const deletedCourseSet = new Set<string>([
    ...current.deletedCourseIds,
    ...(incoming.deletedCourseIds || []),
  ]);
  const deletedSessionSet = new Set<string>([
    ...(current.deletedSessionIds || []),
    ...(incoming.deletedSessionIds || []),
  ]);
  const deletedParticipantSet = new Set<string>([
    ...(current.deletedParticipantIds || []),
    ...(incoming.deletedParticipantIds || []),
  ]);

  // 1. Merge Organizers by ID
  const orgMap = new Map<string, OrganizerBackupRecord>();
  for (const o of current.organizers) {
    if (o && o.id && !deletedOrganizerSet.has(o.id)) {
      orgMap.set(o.id, o);
    }
  }
  if (Array.isArray(incoming.organizers)) {
    for (const o of incoming.organizers) {
      if (o && o.id && !deletedOrganizerSet.has(o.id)) {
        const prev = orgMap.get(o.id);
        if (!prev) {
          orgMap.set(o.id, o);
          continue;
        }
        const prevPwdMs =
          Date.parse(prev.passwordUpdatedAt || prev.updatedAt || prev.createdAt || '') || 0;
        const incPwdMs =
          Date.parse(o.passwordUpdatedAt || o.updatedAt || o.createdAt || '') || 0;
        const prevUpdMs = Date.parse(prev.updatedAt || prev.createdAt || '') || 0;
        const incUpdMs = Date.parse(o.updatedAt || o.createdAt || '') || 0;

        const useIncomingPassword =
          !prev.pinHash || (Boolean(o.pinHash && o.pinSalt) && incPwdMs >= prevPwdMs);
        const baseOrg = incUpdMs >= prevUpdMs ? { ...prev, ...o } : { ...o, ...prev };

        orgMap.set(o.id, {
          ...baseOrg,
          pinHash: useIncomingPassword ? o.pinHash || prev.pinHash || '' : prev.pinHash,
          pinSalt: useIncomingPassword ? o.pinSalt || prev.pinSalt || '' : prev.pinSalt,
          passwordUpdatedAt: useIncomingPassword
            ? o.passwordUpdatedAt || prev.passwordUpdatedAt
            : prev.passwordUpdatedAt,
          updatedAt:
            incUpdMs >= prevUpdMs
              ? o.updatedAt || prev.updatedAt
              : prev.updatedAt,
        });
      }
    }
  }

  // 2. Merge Courses by ID & Checkpoints secara Timestamp-Aware (Data Terbaru Selalu Menang)
  const courseMap = new Map<string, Course>();
  for (const c of current.courses) {
    if (c && c.id && !deletedCourseSet.has(c.id)) {
      courseMap.set(c.id, c);
    }
  }
  if (Array.isArray(incoming.courses)) {
    for (const c of incoming.courses) {
      if (c && c.id && !deletedCourseSet.has(c.id)) {
        const existing = courseMap.get(c.id);
        if (!existing) {
          courseMap.set(c.id, c);
        } else {
          courseMap.set(c.id, mergeCourseSmart(existing, c));
        }
      }
    }
  }

  // 3. Merge Participants by ID
  const partMap = new Map<string, ParticipantBackupRecord>();
  for (const p of current.participants) {
    if (p && p.id && !deletedParticipantSet.has(p.id)) {
      partMap.set(p.id, p);
    }
  }
  if (Array.isArray(incoming.participants)) {
    for (const p of incoming.participants) {
      if (p && p.id && !deletedParticipantSet.has(p.id)) {
        const prev = partMap.get(p.id);
        partMap.set(p.id, {
          ...(prev || {}),
          ...p,
          pinHash: p.pinHash || prev?.pinHash || '',
          pinSalt: p.pinSalt || prev?.pinSalt || '',
        });
      }
    }
  }

  // 4. Merge Sessions by ID secara Monotonik (mencegah skor & durasi mundur ke angka lama)
  const sessionMap = new Map<string, ParticipantSession>();
  for (const s of current.sessions) {
    if (
      s &&
      s.id &&
      !deletedCourseSet.has(s.courseId) &&
      !deletedSessionSet.has(s.id) &&
      !deletedParticipantSet.has(s.participantId)
    ) {
      sessionMap.set(s.id, s);
    }
  }
  if (Array.isArray(incoming.sessions)) {
    for (const s of incoming.sessions) {
      if (
        s &&
        s.id &&
        !deletedCourseSet.has(s.courseId) &&
        !deletedSessionSet.has(s.id) &&
        !deletedParticipantSet.has(s.participantId)
      ) {
        const prev = sessionMap.get(s.id);
        sessionMap.set(s.id, prev ? mergeSessionMonotonically(prev, s) : s);
      }
    }
  }

  // 5. Merge Reports by reportId
  const reportMap = new Map<string, CheckpointReport>();
  for (const r of current.reports) {
    if (
      r &&
      r.reportId &&
      !deletedCourseSet.has(r.courseId) &&
      !deletedSessionSet.has(r.sessionId) &&
      !deletedParticipantSet.has(r.participantId)
    ) {
      reportMap.set(r.reportId, r);
    }
  }
  if (Array.isArray(incoming.reports)) {
    for (const r of incoming.reports) {
      if (
        r &&
        r.reportId &&
        !deletedCourseSet.has(r.courseId) &&
        !deletedSessionSet.has(r.sessionId) &&
        !deletedParticipantSet.has(r.participantId)
      ) {
        const prevRep = reportMap.get(r.reportId);
        reportMap.set(r.reportId, {
          ...(prevRep || {}),
          ...r,
          pointsAwarded: Math.max(
            Number(prevRep?.pointsAwarded) || 0,
            Number(r.pointsAwarded) || 0
          ),
        });
      }
    }
  }

  const merged: OrganizerVaultBackup = {
    organizers: Array.from(orgMap.values()),
    deletedOrganizerIds: Array.from(deletedOrganizerSet),
    courses: Array.from(courseMap.values()),
    deletedCourseIds: Array.from(deletedCourseSet),
    participants: Array.from(partMap.values()),
    deletedParticipantIds: Array.from(deletedParticipantSet),
    sessions: Array.from(sessionMap.values()),
    deletedSessionIds: Array.from(deletedSessionSet),
    reports: Array.from(reportMap.values()),
    updatedAt: new Date().toISOString(),
  };

  schedulePersistOrganizerVaultToLocalStorage(merged, false);

  return merged;
}

export function saveOrganizerCoursesBackup(courses: Course[]): void {
  mergeAndSaveOrganizerVaultBackup({ courses });
}

export function loadOrganizerCoursesBackup(): Course[] {
  return loadOrganizerVaultBackup().courses;
}

export function removeCourseFromOrganizerBackup(courseId: string): void {
  const current = loadOrganizerVaultBackup();
  const nextDeleted = Array.from(
    new Set([...current.deletedCourseIds, courseId])
  );
  const filteredCourses = current.courses.filter((c) => c.id !== courseId);
  const filteredSessions = current.sessions.filter((s) => s.courseId !== courseId);
  const filteredReports = current.reports.filter((r) => r.courseId !== courseId);

  const updated: OrganizerVaultBackup = {
    ...current,
    courses: filteredCourses,
    deletedCourseIds: nextDeleted,
    sessions: filteredSessions,
    reports: filteredReports,
    updatedAt: new Date().toISOString(),
  };

  schedulePersistOrganizerVaultToLocalStorage(updated, true);
}

export function removeOrganizerFromVaultBackup(organizerId: string): void {
  const current = loadOrganizerVaultBackup();
  const nextDeleted = Array.from(
    new Set([...current.deletedOrganizerIds, organizerId])
  );
  const filteredOrganizers = current.organizers.filter(
    (o) => o.id !== organizerId
  );

  const updated: OrganizerVaultBackup = {
    ...current,
    organizers: filteredOrganizers,
    deletedOrganizerIds: nextDeleted,
    updatedAt: new Date().toISOString(),
  };

  schedulePersistOrganizerVaultToLocalStorage(updated, true);
}

export function removeSessionFromVaultBackup(sessionId: string): void {
  const current = loadOrganizerVaultBackup();
  const nextDeletedSessions = Array.from(
    new Set([...(current.deletedSessionIds || []), sessionId])
  );
  const filteredSessions = current.sessions.filter((s) => s.id !== sessionId);
  const filteredReports = current.reports.filter((r) => r.sessionId !== sessionId);

  const updated: OrganizerVaultBackup = {
    ...current,
    sessions: filteredSessions,
    deletedSessionIds: nextDeletedSessions,
    reports: filteredReports,
    updatedAt: new Date().toISOString(),
  };

  schedulePersistOrganizerVaultToLocalStorage(updated, true);
}

export function removeParticipantsFromVaultBackup(participantIds: string[]): void {
  if (!Array.isArray(participantIds) || participantIds.length === 0) return;
  const current = loadOrganizerVaultBackup();
  const delSet = new Set<string>([
    ...(current.deletedParticipantIds || []),
    ...participantIds,
  ]);
  const removedSessionIds = current.sessions
    .filter((s) => delSet.has(s.participantId))
    .map((s) => s.id);
  const delSessSet = new Set<string>([
    ...(current.deletedSessionIds || []),
    ...removedSessionIds,
  ]);

  const updated: OrganizerVaultBackup = {
    ...current,
    participants: current.participants.filter((p) => !delSet.has(p.id)),
    deletedParticipantIds: Array.from(delSet),
    sessions: current.sessions.filter((s) => !delSet.has(s.participantId)),
    deletedSessionIds: Array.from(delSessSet),
    reports: current.reports.filter((r) => !delSet.has(r.participantId)),
    updatedAt: new Date().toISOString(),
  };

  schedulePersistOrganizerVaultToLocalStorage(updated, true);
}


export interface SyncQueueOutcome {
  attempted: number;
  syncedCount: number;
  rejectedCount: number;
  remainingQueueCount: number;
  updatedSession: ParticipantSession | null;
  relayStatus?: any;
  allSessionReports: CheckpointReport[];
  errorMessage?: string;
}

export async function syncPendingReportsWithServer(params: {
  sessionId: string;
  token: string;
  isOfflineSimulated?: boolean;
  forceSyncAllAccepted?: boolean;
  onlyReportTypes?: Array<'START' | 'CHECKPOINT' | 'FINISH'>;
  sessionOverride?: ParticipantSession | null;
  onStatusUpdate?: (reports: CheckpointReport[]) => void;
}): Promise<SyncQueueOutcome> {
  const {
    sessionId,
    token,
    isOfflineSimulated,
    forceSyncAllAccepted,
    onlyReportTypes,
    sessionOverride,
    onStatusUpdate,
  } = params;
  const allReports = await getLocalReportsForSession(sessionId);

  const unsynced = allReports.filter((r) => {
    const matchesStatus =
      r.syncStatus === SyncStatus.SAVED_LOCAL ||
      r.syncStatus === SyncStatus.PENDING_SYNC ||
      r.syncStatus === SyncStatus.SENDING ||
      (forceSyncAllAccepted && r.syncStatus === SyncStatus.ACCEPTED_SERVER);
    if (!matchesStatus) return false;
    if (onlyReportTypes && onlyReportTypes.length > 0) {
      return onlyReportTypes.includes(r.reportType);
    }
    return true;
  });

  if (unsynced.length === 0) {
    return {
      attempted: 0,
      syncedCount: 0,
      rejectedCount: 0,
      remainingQueueCount: 0,
      updatedSession: null,
      allSessionReports: allReports,
    };
  }

  const browserOffline = typeof navigator !== 'undefined' && !navigator.onLine;
  if (browserOffline || isOfflineSimulated) {
    const markedPending = unsynced.map((r) => ({
      ...r,
      syncStatus: SyncStatus.PENDING_SYNC,
    }));
    await saveReportsLocally(markedPending);
    const updatedList = await getLocalReportsForSession(sessionId);
    onStatusUpdate?.(updatedList);
    return {
      attempted: unsynced.length,
      syncedCount: 0,
      rejectedCount: 0,
      remainingQueueCount: unsynced.length,
      updatedSession: null,
      allSessionReports: updatedList,
      errorMessage:
        'Tidak ada koneksi internet. Laporan disimpan aman di antrean perangkat.',
    };
  }

  const markedSending = unsynced.map((r) => ({
    ...r,
    syncStatus: SyncStatus.SENDING,
  }));
  await saveReportsLocally(markedSending);
  if (onStatusUpdate) {
    onStatusUpdate(await getLocalReportsForSession(sessionId));
  }

  // Sertakan juga bukti laporan START lokal yang valid agar jika server sempat cold-start,
  // server otomatis memulihkan status ACTIVE sebelum memvalidasi Pos Checkpoint!
  const localValidStartReport = allReports.find(
    (r) =>
      r.reportType === 'START' && r.syncStatus !== SyncStatus.REJECTED_SERVER
  );
  const payloadReports = [...markedSending];
  if (
    localValidStartReport &&
    !payloadReports.some((r) => r.reportId === localValidStartReport.reportId)
  ) {
    payloadReports.unshift(localValidStartReport);
  }

  const persisted = loadPersistedParticipantState();
  const effectiveSessionSnapshot =
    sessionOverride || persisted.activeSession || null;

  try {
    const response = await fetch('/api/participant/reports/sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        reports: payloadReports,
        sessionSnapshot: effectiveSessionSnapshot,
        courseSnapshot: persisted.activeCourse,
        participantSnapshot: persisted.participant,
      }),
    });

    const rawText = await response.text().catch(() => '');
    if (!response.ok) {
      let errBody: { error?: string } = {};
      try {
        errBody = JSON.parse(rawText);
      } catch {
        errBody = {};
      }
      throw new Error(
        errBody.error || `Gagal menghubungi server (HTTP ${response.status})`
      );
    }

    let data: {
      processedAt: string;
      results: Array<{ report: CheckpointReport; isDuplicate: boolean }>;
      session: ParticipantSession | null;
      relayStatus?: any;
    };
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new Error(
        'Respon server bukan format JSON yang valid (kemungkinan jaringan proxy/server sedang restart).'
      );
    }

    const verifiedReports = data.results.map((item) => item.report);
    await saveReportsLocally(verifiedReports);

    const finalReports = await getLocalReportsForSession(sessionId);
    onStatusUpdate?.(finalReports);

    const unsyncedIds = new Set(unsynced.map((u) => u.reportId));
    const newlyVerified = verifiedReports.filter((r) => unsyncedIds.has(r.reportId));

    const syncedCount = newlyVerified.filter(
      (r) => r.syncStatus === SyncStatus.ACCEPTED_SERVER
    ).length;
    const rejectedCount = newlyVerified.filter(
      (r) => r.syncStatus === SyncStatus.REJECTED_SERVER
    ).length;
    const remainingQueueCount = finalReports.filter(
      (r) =>
        r.syncStatus === SyncStatus.SAVED_LOCAL ||
        r.syncStatus === SyncStatus.PENDING_SYNC
    ).length;

    return {
      attempted: unsynced.length,
      syncedCount,
      rejectedCount,
      remainingQueueCount,
      updatedSession: data.session,
      relayStatus: data.relayStatus ?? undefined,
      allSessionReports: finalReports,
    };
  } catch (err) {
    const revertedToPending = unsynced.map((r) => ({
      ...r,
      syncStatus: SyncStatus.PENDING_SYNC,
    }));
    await saveReportsLocally(revertedToPending);
    const updatedList = await getLocalReportsForSession(sessionId);
    onStatusUpdate?.(updatedList);

    return {
      attempted: unsynced.length,
      syncedCount: 0,
      rejectedCount: 0,
      remainingQueueCount: unsynced.length,
      updatedSession: null,
      allSessionReports: updatedList,
      errorMessage:
        err instanceof Error
          ? err.message
          : 'Pengiriman tertunda karena gangguan jaringan. Akan dicoba ulang otomatis.',
    };
  }
}
