import * as Schema from "effect/Schema";

export const ProjectId = Schema.String.pipe(Schema.brand("ProjectId"));

export type ProjectId = typeof ProjectId.Type;

export const ThreadId = Schema.String.pipe(Schema.brand("ThreadId"));

export type ThreadId = typeof ThreadId.Type;

export const CredentialId = Schema.String.pipe(Schema.brand("CredentialId"));

export type CredentialId = typeof CredentialId.Type;

export const EnvironmentId = Schema.String.pipe(Schema.brand("EnvironmentId"));

export type EnvironmentId = typeof EnvironmentId.Type;

export const McpConnectionId = Schema.String.pipe(Schema.brand("McpConnectionId"));

export type McpConnectionId = typeof McpConnectionId.Type;

export const AuthSessionId = Schema.String.pipe(Schema.brand("AuthSessionId"));

export type AuthSessionId = typeof AuthSessionId.Type;

export const ScheduledTaskId = Schema.String.pipe(Schema.brand("ScheduledTaskId"));

export type ScheduledTaskId = typeof ScheduledTaskId.Type;

export const IssueId = Schema.String.pipe(Schema.brand("IssueId"));

export type IssueId = typeof IssueId.Type;

export const GoalId = Schema.String.pipe(Schema.brand("GoalId"));

export type GoalId = typeof GoalId.Type;

export const AutomationId = Schema.String.pipe(Schema.brand("AutomationId"));

export type AutomationId = typeof AutomationId.Type;
