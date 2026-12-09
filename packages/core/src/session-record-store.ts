import { readFile } from "node:fs/promises";
import path from "node:path";
import type {
	InterruptionEvent,
	ResumeCheckpoint,
	Session,
	SessionTimelineEvent,
	StateSummary,
} from "@mobile-e2e-mcp/contracts";
import { assertSafePathSegment, isRecord, writeJsonFileAtomic } from "./fs-utils.js";
import {
	buildSessionAuditRecord,
	loadArtifactGovernanceConfig,
	loadSessionAuditSchemaConfig,
	type SessionAuditRecord,
} from "./governance.js";
import { coreEvidencePaths, legacyCoreEvidencePaths } from "./output-paths.js";

export interface PersistedSessionRecord {
	session: Session;
	closed: boolean;
	endedAt?: string;
	artifacts: string[];
	updatedAt: string;
	interruptionEvents?: InterruptionEvent[];
	lastInterruptedActionCheckpoint?: ResumeCheckpoint;
}

export interface PersistEndedSessionResult {
	relativePath?: string;
	auditPath?: string;
	auditSyncWarning?: string;
	closed: boolean;
	endedAt?: string;
	finalized: boolean;
}

export interface PersistSessionStateResult {
	relativePath?: string;
	auditPath?: string;
	auditSyncWarning?: string;
	updated: boolean;
}

export interface PersistInterruptionEventResult
	extends PersistSessionStateResult {}

export interface AppendSessionTimelineEventResult {
	relativePath?: string;
	auditPath?: string;
	auditSyncWarning?: string;
	updated: boolean;
}

export interface PersistStartedSessionResult {
	relativePath: string;
	auditPath?: string;
	auditSyncWarning?: string;
}

export interface TimelineQueryResult {
	actionEvent?: SessionTimelineEvent;
	surroundingEvents: SessionTimelineEvent[];
}

export function buildSessionAuditRelativePath(sessionId: string): string {
	assertSafeSessionId(sessionId);
	return path.posix.join(coreEvidencePaths.audit(), `${sessionId}.json`);
}

function buildLegacySessionAuditRelativePath(sessionId: string): string {
	assertSafeSessionId(sessionId);
	return path.posix.join(legacyCoreEvidencePaths.audit(), `${sessionId}.json`);
}

function isSessionRecordShape(value: unknown): value is PersistedSessionRecord {
	if (!isRecord(value) || !isRecord(value.session)) {
		return false;
	}
	return (
		typeof value.session.sessionId === "string" &&
		Array.isArray(value.session.timeline) &&
		typeof value.closed === "boolean" &&
		Array.isArray(value.artifacts) &&
		typeof value.updatedAt === "string" &&
		(value.endedAt === undefined || typeof value.endedAt === "string") &&
		(value.interruptionEvents === undefined ||
			Array.isArray(value.interruptionEvents)) &&
		(value.lastInterruptedActionCheckpoint === undefined ||
			isRecord(value.lastInterruptedActionCheckpoint))
	);
}

function assertSafeSessionId(sessionId: string): void {
	assertSafePathSegment(sessionId, "sessionId", /^[A-Za-z0-9._-]+$/);
}

export function buildSessionRecordRelativePath(sessionId: string): string {
	assertSafeSessionId(sessionId);
	return path.posix.join(coreEvidencePaths.sessions(), `${sessionId}.json`);
}

function buildLegacySessionRecordRelativePath(sessionId: string): string {
	assertSafeSessionId(sessionId);
	return path.posix.join(legacyCoreEvidencePaths.sessions(), `${sessionId}.json`);
}

function buildSessionRecordAbsolutePath(repoRoot: string, sessionId: string): string {
	return path.resolve(repoRoot, buildSessionRecordRelativePath(sessionId));
}

function buildSessionAuditAbsolutePath(repoRoot: string, sessionId: string): string {
	return path.resolve(repoRoot, buildSessionAuditRelativePath(sessionId));
}

function buildLegacySessionRecordAbsolutePath(repoRoot: string, sessionId: string): string {
	return path.resolve(repoRoot, buildLegacySessionRecordRelativePath(sessionId));
}

function buildLegacySessionAuditAbsolutePath(repoRoot: string, sessionId: string): string {
	return path.resolve(repoRoot, buildLegacySessionAuditRelativePath(sessionId));
}

async function writeSessionRecord(
	repoRoot: string,
	sessionId: string,
	record: PersistedSessionRecord,
): Promise<string> {
	const relativePath = buildSessionRecordRelativePath(sessionId);
	const absolutePath = buildSessionRecordAbsolutePath(repoRoot, sessionId);
	await writeJsonFileAtomic(absolutePath, record);
	return relativePath;
}

async function writeSessionAuditRecord(
	repoRoot: string,
	sessionId: string,
	record: SessionAuditRecord,
): Promise<string> {
	const relativePath = buildSessionAuditRelativePath(sessionId);
	const absolutePath = buildSessionAuditAbsolutePath(repoRoot, sessionId);
	await writeJsonFileAtomic(absolutePath, record);
	return relativePath;
}

interface SessionAuditSyncOutcome {
	auditPath?: string;
	auditSyncWarning?: string;
}

async function syncSessionAuditRecord(
	repoRoot: string,
	record: PersistedSessionRecord,
): Promise<SessionAuditSyncOutcome> {
	try {
		const [governanceConfig, schemaConfig] = await Promise.all([
			loadArtifactGovernanceConfig(repoRoot),
			loadSessionAuditSchemaConfig(repoRoot),
		]);
		const auditPath = await writeSessionAuditRecord(
			repoRoot,
			record.session.sessionId,
			buildSessionAuditRecord(record, governanceConfig, schemaConfig),
		);
		return { auditPath };
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		const auditSyncWarning = `[session-audit] sync failed for session ${record.session.sessionId}: ${message}`;
		console.error(JSON.stringify({
			level: "warn",
			code: "SESSION_AUDIT_SYNC_FAILED",
			sessionId: record.session.sessionId,
			message: auditSyncWarning,
		}));
		return { auditSyncWarning };
	}
}

export async function loadSessionRecord(
	repoRoot: string,
	sessionId: string,
): Promise<PersistedSessionRecord | undefined> {
	const absolutePaths = [
		buildSessionRecordAbsolutePath(repoRoot, sessionId),
		buildLegacySessionRecordAbsolutePath(repoRoot, sessionId),
	];
	for (const absolutePath of absolutePaths) {
		try {
			const content = await readFile(absolutePath, "utf8");
		const parsed: unknown = JSON.parse(content);
		if (!isSessionRecordShape(parsed)) {
			throw new Error(`Invalid persisted session record at ${absolutePath}`);
		}
		return parsed;
		} catch (error: unknown) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				continue;
			}
			if (error instanceof SyntaxError) {
				return undefined;
			}
			throw error;
		}
	}
	return undefined;
}

async function readJsonFile<T>(absolutePath: string, fallback: T): Promise<T> {
	try {
		const content = await readFile(absolutePath, "utf8");
		return JSON.parse(content) as T;
	} catch (error: unknown) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return fallback;
		}
		if (error instanceof SyntaxError) {
			return fallback;
		}
		throw error;
	}
}

export async function loadSessionAuditRecord(
	repoRoot: string,
	sessionId: string,
): Promise<SessionAuditRecord | undefined> {
	const current = await readJsonFile<SessionAuditRecord | undefined>(
		buildSessionAuditAbsolutePath(repoRoot, sessionId),
		undefined,
	);
	return current ?? readJsonFile<SessionAuditRecord | undefined>(
		buildLegacySessionAuditAbsolutePath(repoRoot, sessionId),
		undefined,
	);
}

export async function persistStartedSession(
	repoRoot: string,
	session: Session,
): Promise<PersistStartedSessionResult> {
	const record: PersistedSessionRecord = {
		session: {
			...session,
			interruptionEvents: session.interruptionEvents ?? [],
			lastInterruptedActionCheckpoint: session.lastInterruptedActionCheckpoint,
		},
		closed: false,
		artifacts: [],
		updatedAt: new Date().toISOString(),
		interruptionEvents: session.interruptionEvents ?? [],
		lastInterruptedActionCheckpoint: session.lastInterruptedActionCheckpoint,
	};
	const relativePath = await writeSessionRecord(
		repoRoot,
		session.sessionId,
		record,
	);
	const { auditPath, auditSyncWarning } = await syncSessionAuditRecord(repoRoot, record);
	return { relativePath, auditPath, ...(auditSyncWarning ? { auditSyncWarning } : {}) };
}

export async function persistEndedSession(
	repoRoot: string,
	sessionId: string,
	artifacts: string[],
): Promise<PersistEndedSessionResult> {
	const existing = await loadSessionRecord(repoRoot, sessionId);
	if (!existing) {
		return { closed: false, finalized: false };
	}

	if (existing.closed) {
		const { auditPath, auditSyncWarning } = await syncSessionAuditRecord(repoRoot, existing);
		return {
			relativePath: buildSessionRecordRelativePath(sessionId),
			auditPath,
			...(auditSyncWarning ? { auditSyncWarning } : {}),
			closed: true,
			endedAt: existing.endedAt,
			finalized: true,
		};
	}

	const endedAt = new Date().toISOString();
	const nextSession: Session = {
		...existing.session,
		timeline: [
			...existing.session.timeline,
			{
				timestamp: endedAt,
				type: "session_ended",
				detail:
					artifacts.length > 0
						? `Closed session with ${String(artifacts.length)} artifact(s).`
						: "Closed session without recorded artifacts.",
			},
		],
	};

	const nextRecord: PersistedSessionRecord = {
		session: nextSession,
		closed: true,
		endedAt,
		artifacts,
		updatedAt: endedAt,
	};
	const relativePath = await writeSessionRecord(repoRoot, sessionId, nextRecord);
	const { auditPath, auditSyncWarning } = await syncSessionAuditRecord(repoRoot, nextRecord);
	return { relativePath, auditPath, ...(auditSyncWarning ? { auditSyncWarning } : {}), closed: true, endedAt, finalized: true };
}

export async function persistSessionState(
	repoRoot: string,
	sessionId: string,
	stateSummary: StateSummary,
	event: SessionTimelineEvent,
	artifacts: string[] = [],
): Promise<PersistSessionStateResult> {
	const existing = await loadSessionRecord(repoRoot, sessionId);
	if (!existing) {
		return { updated: false };
	}

	const nextArtifacts = Array.from(new Set([...existing.artifacts, ...artifacts]));
	const updatedAt = new Date().toISOString();
	const nextRecord: PersistedSessionRecord = {
		...existing,
		session: {
			...existing.session,
			latestStateSummary: stateSummary,
			timeline: [...existing.session.timeline, event],
			interruptionEvents: existing.session.interruptionEvents,
			lastInterruptedActionCheckpoint:
				existing.session.lastInterruptedActionCheckpoint,
		},
		artifacts: nextArtifacts,
		updatedAt,
		interruptionEvents: existing.interruptionEvents,
		lastInterruptedActionCheckpoint: existing.lastInterruptedActionCheckpoint,
	};
	const relativePath = await writeSessionRecord(repoRoot, sessionId, nextRecord);
	const { auditPath, auditSyncWarning } = await syncSessionAuditRecord(repoRoot, nextRecord);

	return {
		relativePath,
		auditPath,
		...(auditSyncWarning ? { auditSyncWarning } : {}),
		updated: true,
	};
}

export async function persistInterruptionEvent(
	repoRoot: string,
	sessionId: string,
	interruptionEvent: InterruptionEvent,
	stateSummary: StateSummary,
	timelineEvent: SessionTimelineEvent,
	artifacts: string[] = [],
	checkpoint?: ResumeCheckpoint,
): Promise<PersistInterruptionEventResult> {
	const existing = await loadSessionRecord(repoRoot, sessionId);
	if (!existing) {
		return { updated: false };
	}

	const nextArtifacts = Array.from(new Set([...existing.artifacts, ...artifacts]));
	const updatedAt = new Date().toISOString();
	const nextInterruptionEvents = [
		...(existing.interruptionEvents ?? []),
		interruptionEvent,
	];

	const nextRecord: PersistedSessionRecord = {
		...existing,
		session: {
			...existing.session,
			latestStateSummary: stateSummary,
			timeline: [...existing.session.timeline, timelineEvent],
			interruptionEvents: nextInterruptionEvents,
			lastInterruptedActionCheckpoint:
				checkpoint ?? existing.lastInterruptedActionCheckpoint,
		},
		artifacts: nextArtifacts,
		updatedAt,
		interruptionEvents: nextInterruptionEvents,
		lastInterruptedActionCheckpoint:
			checkpoint ?? existing.lastInterruptedActionCheckpoint,
	};

	const relativePath = await writeSessionRecord(repoRoot, sessionId, nextRecord);
	const { auditPath, auditSyncWarning } = await syncSessionAuditRecord(repoRoot, nextRecord);
	return {
		relativePath,
		auditPath,
		...(auditSyncWarning ? { auditSyncWarning } : {}),
		updated: true,
	};
}

export async function appendSessionTimelineEvent(
	repoRoot: string,
	sessionId: string,
	event: SessionTimelineEvent,
	artifacts: string[] = [],
): Promise<AppendSessionTimelineEventResult> {
	const existing = await loadSessionRecord(repoRoot, sessionId);
	if (!existing) {
		return { updated: false };
	}

	const nextArtifacts = Array.from(new Set([...existing.artifacts, ...artifacts]));
	const updatedAt = new Date().toISOString();
	const nextRecord: PersistedSessionRecord = {
		...existing,
		session: {
			...existing.session,
			timeline: [...existing.session.timeline, event],
		},
		artifacts: nextArtifacts,
		updatedAt,
	};
	const relativePath = await writeSessionRecord(repoRoot, sessionId, nextRecord);
	const { auditPath, auditSyncWarning } = await syncSessionAuditRecord(repoRoot, nextRecord);

	return {
		relativePath,
		auditPath,
		...(auditSyncWarning ? { auditSyncWarning } : {}),
		updated: true,
	};
}

export async function persistSessionArtifacts(
	repoRoot: string,
	sessionId: string,
	artifacts: string[],
): Promise<PersistSessionStateResult> {
	const existing = await loadSessionRecord(repoRoot, sessionId);
	if (!existing) {
		return { updated: false };
	}

	const nextRecord: PersistedSessionRecord = {
		...existing,
		artifacts: Array.from(new Set([...existing.artifacts, ...artifacts])),
		updatedAt: new Date().toISOString(),
	};
	const relativePath = await writeSessionRecord(repoRoot, sessionId, nextRecord);
	const { auditPath, auditSyncWarning } = await syncSessionAuditRecord(repoRoot, nextRecord);
	return {
		relativePath,
		auditPath,
		...(auditSyncWarning ? { auditSyncWarning } : {}),
		updated: true,
	};
}

export async function queryTimelineAroundAction(
	repoRoot: string,
	sessionId: string,
	actionId: string,
	radius = 3,
): Promise<TimelineQueryResult> {
	const existing = await loadSessionRecord(repoRoot, sessionId);
	if (!existing) {
		return { surroundingEvents: [] };
	}

	const index = existing.session.timeline.findIndex(
		(event) => event.actionId === actionId || event.eventId === actionId,
	);
	if (index < 0) {
		return { surroundingEvents: [] };
	}

	return {
		actionEvent: existing.session.timeline[index],
		surroundingEvents: existing.session.timeline.slice(
			Math.max(0, index - radius),
			index + radius + 1,
		),
	};
}
