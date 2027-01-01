import { Api } from "@farstep/contract/Api";
import { BrowserComment } from "@farstep/contract/Browser";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import { awaitsIcon, type Project } from "@farstep/contract/Project";
import { ReviewComment } from "@farstep/contract/Review";
import { ThreadSummary } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { Command, Query, UiRpc } from "effect/ui";
import { ApiClient } from "./ApiClient.ts";
import { sendOnce } from "./SendOnce.ts";

/** Invalidation tags: a Command invalidates a tag and every query carrying it refetches. */
export const ProjectsTag = Query.Tag("projects");

/** The person's own MCP connections. */
const McpTag = Query.Tag("mcp");
export const ThreadsTag = Query.Tag("threads");
export const CredentialsTag = Query.Tag("credentials");
export const EnvironmentsTag = Query.Tag("environments");
export const MemoryTag = Query.Tag("memory");
export const ArtifactsTag = Query.Tag("artifacts");
export const AutomationsTag = Query.Tag("automations");
export const IssuesTag = Query.Tag("issues");
const WorkflowsTag = Query.Tag("workflows");
export const SharesTag = Query.Tag("shares");
export const SetupCacheTag = Query.Tag("setup-cache");
export const PipelinesTag = Query.Tag("pipelines");
export const ReviewsTag = Query.Tag("reviews");
export const CommentsTag = Query.Tag("comments");
const MergesTag = Query.Tag("merges");

const InboxTag = Query.Tag("inbox");

/** What a screen can show that it did not load, so "Try again" asks for it (`LoadFailed.ts`). */
export const ShownTag = Query.Tag("shown");

/*
 * Queries and stream queries: fetched and cached by the runtime, never copied into a Model.
 * A `persist` query shows its last answer after a reload, while it is asked again (Kept.ts).
 */

/** Often only while a new project still gets its icon. */
const projectsEvery = (projects: ReadonlyArray<Project>) =>
  projects.some((project) => awaitsIcon(project, Date.now())) ? "2 seconds" : "20 seconds";

export class ListProjects extends UiRpc.QueryService<ListProjects>()("farstep/ListProjects", {
  group: Api,
  client: ApiClient,
  tag: "ListProjects",
  tags: [ProjectsTag, ShownTag],
  staleTime: "10 seconds",
  persist: true,
  // The sidebar shows which chats work or need the owner.
  refetchInterval: (list) => projectsEvery(AsyncResult.getOrElse(list, () => [])),
}) {}

export class GetProject extends UiRpc.QueryService<GetProject>()("farstep/GetProject", {
  group: Api,
  client: ApiClient,
  tag: "GetProject",
  tags: [ProjectsTag, ShownTag],
  staleTime: "10 seconds",
  persist: true,
  // An agent or another person can add a tab to it.
  refetchInterval: (project) =>
    projectsEvery(AsyncResult.isSuccess(project) ? [project.value] : []),
}) {}

export class ListThreads extends Query.Service<ListThreads>()("farstep/ListThreads", {
  args: { projectId: ProjectId },
  success: Schema.Array(ThreadSummary),
  error: UiRpc.schemas({ group: Api, tag: "ListThreads" }).error,
  tags: [ThreadsTag],
  staleTime: "3 seconds",
  persist: true,
  refetchInterval: "4 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;
      const lists = new Map<ProjectId, { mark: string; threads: ReadonlyArray<ThreadSummary> }>();

      return ({ projectId }) =>
        Effect.gen(function* () {
          // The list of the mark that goes out: another request can bring a newer one meanwhile.
          const had = lists.get(projectId);
          const known = had?.mark ?? "";
          const answer = yield* UiRpc.wrap(client.ListThreads({ projectId, known }));

          // An older server sends the plain list.
          if (!("mark" in answer)) return answer;

          if (answer.threads === null) return had?.threads ?? [];

          lists.set(projectId, { mark: answer.mark, threads: answer.threads });

          return answer.threads;
        });
    }),
  );
}

/** For search: read when it opens, and not kept or asked again. */
export class ListAllThreads extends UiRpc.QueryService<ListAllThreads>()("farstep/ListAllThreads", {
  group: Api,
  client: ApiClient,
  tag: "ListAllThreads",
  tags: [ThreadsTag],
  staleTime: "10 seconds",
}) {}

/** What needs the person, of all projects: the page, and the number in the sidebar. */
export class GetInbox extends UiRpc.QueryService<GetInbox>()("farstep/GetInbox", {
  group: Api,
  client: ApiClient,
  tag: "GetInbox",
  tags: [InboxTag, ThreadsTag, MergesTag, ShownTag],
  staleTime: "5 seconds",
  // Not kept in the browser: what was answered elsewhere since would still ask.
  refetchInterval: "20 seconds",
}) {}

/** For the History tab: read when it opens. */
export class ListInboxHistory extends UiRpc.QueryService<ListInboxHistory>()(
  "farstep/ListInboxHistory",
  {
    group: Api,
    client: ApiClient,
    tag: "ListInboxHistory",
    tags: [InboxTag, ThreadsTag, MergesTag, ShownTag],
    staleTime: "5 seconds",
    refetchInterval: "20 seconds",
  },
) {}

export class SetInboxLater extends UiRpc.CommandService<SetInboxLater>()("farstep/SetInboxLater", {
  group: Api,
  client: ApiClient,
  tag: "SetInboxLater",
  invalidates: () => [InboxTag],
}) {}

export class WatchThread extends UiRpc.StreamService<WatchThread>()("farstep/WatchThread", {
  group: Api,
  client: ApiClient,
  tag: "WatchThread",
}) {}

export class ListCredentials extends UiRpc.QueryService<ListCredentials>()(
  "farstep/ListCredentials",
  {
    group: Api,
    client: ApiClient,
    tag: "ListCredentials",
    tags: [CredentialsTag],
    staleTime: "10 seconds",
    persist: true,
  },
) {}

/** The organization's keys, which shared projects run on. */
export class ListTeamCredentials extends UiRpc.QueryService<ListTeamCredentials>()(
  "farstep/ListTeamCredentials",
  {
    group: Api,
    client: ApiClient,
    tag: "ListTeamCredentials",
    tags: [CredentialsTag],
    staleTime: "10 seconds",
  },
) {}

/** Starts the sign-in workspace when Credentials opens; the answer is the id to sign in on. */
export class WarmSignIn extends UiRpc.QueryService<WarmSignIn>()("farstep/WarmSignIn", {
  group: Api,
  client: ApiClient,
  tag: "WarmSignIn",
  // Asking again is cheap (a fresh warm sign-in is kept), and it re-warms after a deploy.
  staleTime: "30 seconds",
  // A warm sign-in is used for 8 minutes: ask again before that, so an open page stays ready.
  refetchInterval: "4 minutes",
}) {}

export class ListEnvironments extends UiRpc.QueryService<ListEnvironments>()(
  "farstep/ListEnvironments",
  {
    group: Api,
    client: ApiClient,
    tag: "ListEnvironments",
    tags: [EnvironmentsTag, ShownTag],
    staleTime: "30 seconds",
  },
) {}

export class ListMemory extends UiRpc.QueryService<ListMemory>()("farstep/ListMemory", {
  group: Api,
  client: ApiClient,
  tag: "ListMemory",
  tags: [MemoryTag],
  staleTime: "10 seconds",
}) {}

export class ListArtifacts extends UiRpc.QueryService<ListArtifacts>()("farstep/ListArtifacts", {
  group: Api,
  client: ApiClient,
  tag: "ListArtifacts",
  tags: [ArtifactsTag],
  staleTime: "10 seconds",
}) {}

export class GetArtifact extends UiRpc.QueryService<GetArtifact>()("farstep/GetArtifact", {
  group: Api,
  client: ApiClient,
  tag: "GetArtifact",
  tags: [ArtifactsTag, ShownTag],
  staleTime: "10 seconds",
  // A page in the side panel stays open while threads save new versions of it.
  refetchInterval: "60 seconds",
}) {}

/** A screen of an extension. It changes only with a new version of the extension. */
export class GetScreen extends UiRpc.QueryService<GetScreen>()("farstep/GetScreen", {
  group: Api,
  client: ApiClient,
  tag: "GetScreen",
  tags: [ShownTag],
  staleTime: "10 seconds",
}) {}

export class ListNotifications extends UiRpc.QueryService<ListNotifications>()(
  "farstep/ListNotifications",
  {
    group: Api,
    client: ApiClient,
    tag: "ListNotifications",
    tags: [ThreadsTag],
    staleTime: "5 seconds",
    refetchInterval: "15 seconds",
  },
) {}

export class ListPullRequestChecks extends UiRpc.QueryService<ListPullRequestChecks>()(
  "farstep/ListPullRequestChecks",
  {
    group: Api,
    client: ApiClient,
    tag: "ListPullRequestChecks",
    tags: [ThreadsTag],
    staleTime: "15 seconds",
    refetchInterval: "30 seconds",
  },
) {}

export class StartAuth extends UiRpc.StreamService<StartAuth>()("farstep/StartAuth", {
  group: Api,
  client: ApiClient,
  tag: "StartAuth",
}) {}

export class WatchNotifications extends UiRpc.StreamService<WatchNotifications>()(
  "farstep/WatchNotifications",
  { group: Api, client: ApiClient, tag: "WatchNotifications" },
) {}

/* Commands: every change goes to the server. */

export class CreateProject extends UiRpc.CommandService<CreateProject>()("farstep/CreateProject", {
  group: Api,
  client: ApiClient,
  tag: "CreateProject",
  invalidates: () => [ProjectsTag],
}) {}

export class UpdateProject extends UiRpc.CommandService<UpdateProject>()("farstep/UpdateProject", {
  group: Api,
  client: ApiClient,
  tag: "UpdateProject",
  invalidates: () => [ProjectsTag, ThreadsTag, ControlsTag],
}) {}

export class DeleteProject extends UiRpc.CommandService<DeleteProject>()("farstep/DeleteProject", {
  group: Api,
  client: ApiClient,
  tag: "DeleteProject",
  invalidates: () => [ProjectsTag],
}) {}

export class ShareProject extends UiRpc.CommandService<ShareProject>()("farstep/ShareProject", {
  group: Api,
  client: ApiClient,
  tag: "ShareProject",
  invalidates: () => [ProjectsTag, ThreadsTag, EnvironmentsTag, ControlsTag],
}) {}

export class SetProjectSharing extends UiRpc.CommandService<SetProjectSharing>()(
  "farstep/SetProjectSharing",
  {
    group: Api,
    client: ApiClient,
    tag: "SetProjectSharing",
    invalidates: () => [ProjectsTag],
  },
) {}

/** Make a repository stored in Farstep and add it to the project. */
export class CreateCodeRepo extends UiRpc.CommandService<CreateCodeRepo>()(
  "farstep/CreateCodeRepo",
  {
    group: Api,
    client: ApiClient,
    tag: "CreateCodeRepo",
    invalidates: () => [ProjectsTag],
  },
) {}

/** A short-lived token to clone or push a Farstep-stored repository from the owner's machine. */
export class GetCodeRepoAccess extends UiRpc.CommandService<GetCodeRepoAccess>()(
  "farstep/GetCodeRepoAccess",
  {
    group: Api,
    client: ApiClient,
    tag: "GetCodeRepoAccess",
  },
) {}

export class GetChangeDiff extends UiRpc.QueryService<GetChangeDiff>()("farstep/GetChangeDiff", {
  group: Api,
  client: ApiClient,
  tag: "GetChangeDiff",
  tags: [ThreadsTag],
  staleTime: "15 seconds",
}) {}

/* ---------- checks and deploys of repositories stored in Farstep ---------- */

/** The checks of one commit, for a change request's card. */
export class GetChecks extends UiRpc.QueryService<GetChecks>()("farstep/GetChecks", {
  group: Api,
  client: ApiClient,
  tag: "GetChecks",
  tags: [PipelinesTag],
  staleTime: "3 seconds",
  refetchInterval: "6 seconds",
}) {}

/** The checks of several commits, for a list of change requests. */
export class ListChecks extends UiRpc.QueryService<ListChecks>()("farstep/ListChecks", {
  group: Api,
  client: ApiClient,
  tag: "ListChecks",
  tags: [PipelinesTag],
  staleTime: "5 seconds",
  refetchInterval: "10 seconds",
}) {}

export class GetPreview extends UiRpc.QueryService<GetPreview>()("farstep/GetPreview", {
  group: Api,
  client: ApiClient,
  tag: "GetPreview",
  tags: [PipelinesTag],
  staleTime: "5 seconds",
  refetchInterval: "10 seconds",
}) {}

export const DeploymentSecretsTag = Query.Tag("deployment-secrets");

export class ListDeploymentSecrets extends UiRpc.QueryService<ListDeploymentSecrets>()(
  "farstep/ListDeploymentSecrets",
  {
    group: Api,
    client: ApiClient,
    tag: "ListDeploymentSecrets",
    tags: [DeploymentSecretsTag],
    staleTime: "30 seconds",
  },
) {}

export class SaveDeploymentSecret extends UiRpc.CommandService<SaveDeploymentSecret>()(
  "farstep/SaveDeploymentSecret",
  {
    group: Api,
    client: ApiClient,
    tag: "SaveDeploymentSecret",
    invalidates: () => [DeploymentSecretsTag],
  },
) {}

export class DeleteDeploymentSecret extends UiRpc.CommandService<DeleteDeploymentSecret>()(
  "farstep/DeleteDeploymentSecret",
  {
    group: Api,
    client: ApiClient,
    tag: "DeleteDeploymentSecret",
    invalidates: () => [DeploymentSecretsTag],
  },
) {}

export const PreviewKeysTag = Query.Tag("preview-keys");

export class ListPreviewKeys extends UiRpc.QueryService<ListPreviewKeys>()(
  "farstep/ListPreviewKeys",
  {
    group: Api,
    client: ApiClient,
    tag: "ListPreviewKeys",
    tags: [PreviewKeysTag],
    staleTime: "30 seconds",
  },
) {}

export class SavePreviewKey extends UiRpc.CommandService<SavePreviewKey>()(
  "farstep/SavePreviewKey",
  {
    group: Api,
    client: ApiClient,
    tag: "SavePreviewKey",
    invalidates: () => [PreviewKeysTag],
  },
) {}

export class DeletePreviewKey extends UiRpc.CommandService<DeletePreviewKey>()(
  "farstep/DeletePreviewKey",
  {
    group: Api,
    client: ApiClient,
    tag: "DeletePreviewKey",
    invalidates: () => [PreviewKeysTag],
  },
) {}

export class ListActions extends UiRpc.QueryService<ListActions>()("farstep/ListActions", {
  group: Api,
  client: ApiClient,
  tag: "ListActions",
  tags: [PipelinesTag, ProjectsTag],
  staleTime: "10 seconds",
}) {}

export class ListPipelines extends UiRpc.QueryService<ListPipelines>()("farstep/ListPipelines", {
  group: Api,
  client: ApiClient,
  tag: "ListPipelines",
  tags: [PipelinesTag],
  staleTime: "2 seconds",
  refetchInterval: "4 seconds",
}) {}

export class GetPipelineLog extends UiRpc.QueryService<GetPipelineLog>()("farstep/GetPipelineLog", {
  group: Api,
  client: ApiClient,
  tag: "GetPipelineLog",
  tags: [PipelinesTag],
  staleTime: "2 seconds",
  refetchInterval: "4 seconds",
}) {}

export class StartPipeline extends UiRpc.CommandService<StartPipeline>()("farstep/StartPipeline", {
  group: Api,
  client: ApiClient,
  tag: "StartPipeline",
  invalidates: () => [PipelinesTag],
}) {}

export class CancelPipeline extends UiRpc.CommandService<CancelPipeline>()(
  "farstep/CancelPipeline",
  {
    group: Api,
    client: ApiClient,
    tag: "CancelPipeline",
    invalidates: () => [PipelinesTag],
  },
) {}

export class StopThread extends UiRpc.CommandService<StopThread>()("farstep/StopThread", {
  group: Api,
  client: ApiClient,
  tag: "StopThread",
  invalidates: () => [ThreadsTag],
}) {}

/** Starts the thread's workspace while the person types; nothing on the page depends on it. */
export class WarmThread extends UiRpc.CommandService<WarmThread>()("farstep/WarmThread", {
  group: Api,
  client: ApiClient,
  tag: "WarmThread",
}) {}

export class SendNow extends UiRpc.CommandService<SendNow>()("farstep/SendNow", {
  group: Api,
  client: ApiClient,
  tag: "SendNow",
  invalidates: () => [ThreadsTag],
}) {}

export class RemoveWaiting extends UiRpc.CommandService<RemoveWaiting>()("farstep/RemoveWaiting", {
  group: Api,
  client: ApiClient,
  tag: "RemoveWaiting",
}) {}

export class React extends UiRpc.CommandService<React>()("farstep/React", {
  group: Api,
  client: ApiClient,
  tag: "React",
}) {}

export class ResolveThread extends UiRpc.CommandService<ResolveThread>()("farstep/ResolveThread", {
  group: Api,
  client: ApiClient,
  tag: "ResolveThread",
  invalidates: () => [ThreadsTag],
}) {}

export class RenameThread extends UiRpc.CommandService<RenameThread>()("farstep/RenameThread", {
  group: Api,
  client: ApiClient,
  tag: "RenameThread",
  invalidates: () => [ThreadsTag],
}) {}

export class StarThread extends UiRpc.CommandService<StarThread>()("farstep/StarThread", {
  group: Api,
  client: ApiClient,
  tag: "StarThread",
  invalidates: () => [ThreadsTag],
}) {}

/** The person saw the answer that came at `read`. */
export class ReadThread extends UiRpc.CommandService<ReadThread>()("farstep/ReadThread", {
  group: Api,
  client: ApiClient,
  tag: "WarmThread",
  invalidates: () => [ThreadsTag, InboxTag],
}) {}

/** The person saw every answer, in all projects. */
export class ReadAllThreads extends UiRpc.CommandService<ReadAllThreads>()(
  "farstep/ReadAllThreads",
  {
    group: Api,
    client: ApiClient,
    tag: "ReadAllThreads",
    invalidates: () => [ThreadsTag, InboxTag],
  },
) {}

export class RemindThread extends UiRpc.CommandService<RemindThread>()("farstep/RemindThread", {
  group: Api,
  client: ApiClient,
  tag: "RemindThread",
  invalidates: () => [ThreadsTag, InboxTag],
}) {}

export class HideAttachments extends UiRpc.CommandService<HideAttachments>()(
  "farstep/HideAttachments",
  {
    group: Api,
    client: ApiClient,
    tag: "HideAttachments",
    invalidates: () => [ThreadsTag],
  },
) {}

export class DeleteThread extends UiRpc.CommandService<DeleteThread>()("farstep/DeleteThread", {
  group: Api,
  client: ApiClient,
  tag: "DeleteThread",
  invalidates: () => [ThreadsTag, SharesTag],
}) {}

export class GetThreadShare extends UiRpc.QueryService<GetThreadShare>()("farstep/GetThreadShare", {
  group: Api,
  client: ApiClient,
  tag: "GetThreadShare",
  tags: [SharesTag],
  staleTime: "10 seconds",
}) {}

export class ShareThread extends UiRpc.CommandService<ShareThread>()("farstep/ShareThread", {
  group: Api,
  client: ApiClient,
  tag: "ShareThread",
  invalidates: () => [SharesTag],
}) {}

export class UnshareThread extends UiRpc.CommandService<UnshareThread>()("farstep/UnshareThread", {
  group: Api,
  client: ApiClient,
  tag: "UnshareThread",
  invalidates: () => [SharesTag],
}) {}

export class ForkThread extends UiRpc.CommandService<ForkThread>()("farstep/ForkThread", {
  group: Api,
  client: ApiClient,
  tag: "ForkThread",
  invalidates: () => [ThreadsTag, ProjectsTag],
}) {}

export class ResumeThread extends UiRpc.CommandService<ResumeThread>()("farstep/ResumeThread", {
  group: Api,
  client: ApiClient,
  tag: "ResumeThread",
  invalidates: () => [ThreadsTag],
}) {}

export class LandThread extends UiRpc.CommandService<LandThread>()("farstep/LandThread", {
  group: Api,
  client: ApiClient,
  tag: "LandThread",
  invalidates: () => [ThreadsTag, MergesTag],
}) {}

/** The merge rule, a grant, the queue and the last merges of a project. */
export class GetMerges extends UiRpc.QueryService<GetMerges>()("farstep/GetMerges", {
  group: Api,
  client: ApiClient,
  tag: "GetMerges",
  tags: [MergesTag, ShownTag],
  staleTime: "3 seconds",
  refetchInterval: "6 seconds",
}) {}

export class SaveMergeRule extends UiRpc.CommandService<SaveMergeRule>()("farstep/SaveMergeRule", {
  group: Api,
  client: ApiClient,
  tag: "SaveMergeRule",
  invalidates: () => [MergesTag],
}) {}

export class QueueMerge extends UiRpc.CommandService<QueueMerge>()("farstep/QueueMerge", {
  group: Api,
  client: ApiClient,
  tag: "QueueMerge",
  invalidates: () => [MergesTag, ThreadsTag],
}) {}

export class AnswerBrokenMerge extends UiRpc.CommandService<AnswerBrokenMerge>()(
  "farstep/AnswerBrokenMerge",
  {
    group: Api,
    client: ApiClient,
    tag: "AnswerBrokenMerge",
    invalidates: () => [MergesTag, ThreadsTag],
  },
) {}

export class DisconnectFolder extends UiRpc.CommandService<DisconnectFolder>()(
  "farstep/DisconnectFolder",
  { group: Api, client: ApiClient, tag: "DisconnectFolder", invalidates: () => [ThreadsTag] },
) {}

export class SetAutoFix extends UiRpc.CommandService<SetAutoFix>()("farstep/SetAutoFix", {
  group: Api,
  client: ApiClient,
  tag: "SetAutoFix",
  invalidates: () => [ThreadsTag],
}) {}

export class SetThreadModel extends UiRpc.CommandService<SetThreadModel>()(
  "farstep/SetThreadModel",
  { group: Api, client: ApiClient, tag: "SetThreadModel", invalidates: () => [ThreadsTag] },
) {}

export class AuthInput extends UiRpc.CommandService<AuthInput>()("farstep/AuthInput", {
  group: Api,
  client: ApiClient,
  tag: "AuthInput",
}) {}

export class DeleteCredential extends UiRpc.CommandService<DeleteCredential>()(
  "farstep/DeleteCredential",
  { group: Api, client: ApiClient, tag: "DeleteCredential", invalidates: () => [CredentialsTag] },
) {}

export class SaveEnvironment extends UiRpc.CommandService<SaveEnvironment>()(
  "farstep/SaveEnvironment",
  { group: Api, client: ApiClient, tag: "SaveEnvironment", invalidates: () => [EnvironmentsTag] },
) {}

/** The value goes to the server and stays in no cache here. */
export class GiveSecret extends UiRpc.CommandService<GiveSecret>()("farstep/GiveSecret", {
  group: Api,
  client: ApiClient,
  tag: "GiveSecret",
  invalidates: () => [EnvironmentsTag, ThreadsTag],
}) {}

export class MemoryHistory extends UiRpc.QueryService<MemoryHistory>()("farstep/MemoryHistory", {
  group: Api,
  client: ApiClient,
  tag: "MemoryHistory",
  tags: [MemoryTag],
  staleTime: "10 seconds",
}) {}

export class GetMemoryLearning extends UiRpc.QueryService<GetMemoryLearning>()(
  "farstep/GetMemoryLearning",
  {
    group: Api,
    client: ApiClient,
    tag: "GetMemoryLearning",
    tags: [MemoryTag],
    staleTime: "10 seconds",
  },
) {}

export class SetMemoryLearning extends UiRpc.CommandService<SetMemoryLearning>()(
  "farstep/SetMemoryLearning",
  { group: Api, client: ApiClient, tag: "SetMemoryLearning", invalidates: () => [MemoryTag] },
) {}

export class ReadMemoryVersion extends UiRpc.QueryService<ReadMemoryVersion>()(
  "farstep/ReadMemoryVersion",
  { group: Api, client: ApiClient, tag: "ReadMemoryVersion", staleTime: "1 hour" },
) {}

export class ListPendingMemory extends UiRpc.QueryService<ListPendingMemory>()(
  "farstep/ListPendingMemory",
  {
    group: Api,
    client: ApiClient,
    tag: "ListPendingMemory",
    tags: [MemoryTag],
    staleTime: "30 seconds",
    persist: true,
  },
) {}

export class ResolvePendingMemory extends UiRpc.CommandService<ResolvePendingMemory>()(
  "farstep/ResolvePendingMemory",
  { group: Api, client: ApiClient, tag: "ResolvePendingMemory", invalidates: () => [MemoryTag] },
) {}

export class WriteMemory extends UiRpc.CommandService<WriteMemory>()("farstep/WriteMemory", {
  group: Api,
  client: ApiClient,
  tag: "WriteMemory",
  invalidates: () => [MemoryTag],
}) {}

export class DeleteMemory extends UiRpc.CommandService<DeleteMemory>()("farstep/DeleteMemory", {
  group: Api,
  client: ApiClient,
  tag: "DeleteMemory",
  invalidates: () => [MemoryTag],
}) {}

export class DeleteArtifact extends UiRpc.CommandService<DeleteArtifact>()(
  "farstep/DeleteArtifact",
  {
    group: Api,
    client: ApiClient,
    tag: "DeleteArtifact",
    // Its tab goes with it.
    invalidates: () => [ArtifactsTag, ProjectsTag],
  },
) {}

export class SetArtifactTab extends UiRpc.CommandService<SetArtifactTab>()(
  "farstep/SetArtifactTab",
  { group: Api, client: ApiClient, tag: "SetArtifactTab", invalidates: () => [ProjectsTag] },
) {}

export class ListDocumentComments extends UiRpc.QueryService<ListDocumentComments>()(
  "farstep/ListDocumentComments",
  {
    group: Api,
    client: ApiClient,
    tag: "ListDocumentComments",
    tags: [CommentsTag],
    staleTime: "10 seconds",
    refetchInterval: "60 seconds",
  },
) {}

export class ChangeDocumentComment extends UiRpc.CommandService<ChangeDocumentComment>()(
  "farstep/ChangeDocumentComment",
  { group: Api, client: ApiClient, tag: "ChangeDocumentComment", invalidates: () => [CommentsTag] },
) {}

export class SendDocumentComments extends UiRpc.CommandService<SendDocumentComments>()(
  "farstep/SendDocumentComments",
  {
    group: Api,
    client: ApiClient,
    tag: "SendDocumentComments",
    invalidates: () => [CommentsTag, ThreadsTag],
  },
) {}

export class SaveDocument extends UiRpc.CommandService<SaveDocument>()("farstep/SaveDocument", {
  group: Api,
  client: ApiClient,
  tag: "SaveDocument",
  invalidates: () => [ArtifactsTag],
}) {}

/** An agent of the chat beside the document answered a comment: read the comments again. */
export class ReadCommentsAgain extends Command.Service<ReadCommentsAgain>()(
  "farstep/ReadCommentsAgain",
  { args: {}, success: Schema.Void, invalidates: () => [CommentsTag] },
) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

/** A thread just saved a page: read the project's tabs and its pages again. */
export class ReadPagesAgain extends Command.Service<ReadPagesAgain>()("farstep/ReadPagesAgain", {
  args: {},
  success: Schema.Void,
  invalidates: () => [ProjectsTag, ArtifactsTag],
}) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

/** Asks the thread that made a page to correct it. */
export class AskForFix extends Command.Service<AskForFix>()("farstep/AskForFix", {
  args: { threadId: ThreadId, text: Schema.String },
  success: Schema.Void,
  error: Schema.String,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return (message) =>
        sendOnce(JSON.stringify(message), (requestId) =>
          client.SendMessage({ ...message, requestId }),
        ).pipe(Effect.mapError(() => "The message was not sent."));
    }),
  );
}

export class ForgetArtifactTool extends UiRpc.CommandService<ForgetArtifactTool>()(
  "farstep/ForgetArtifactTool",
  { group: Api, client: ApiClient, tag: "ForgetArtifactTool", invalidates: () => [ArtifactsTag] },
) {}

export class ListMcpConnections extends UiRpc.QueryService<ListMcpConnections>()(
  "farstep/ListMcpConnections",
  {
    group: Api,
    client: ApiClient,
    tag: "ListMcpConnections",
    tags: [McpTag],
    staleTime: "10 seconds",
    // A sign-in ends in another tab.
    refetchInterval: "20 seconds",
  },
) {}

export class SetMcpGateway extends UiRpc.CommandService<SetMcpGateway>()("farstep/SetMcpGateway", {
  group: Api,
  client: ApiClient,
  tag: "SetMcpGateway",
  invalidates: () => [ProjectsTag],
}) {}

export class AddMcpConnection extends UiRpc.CommandService<AddMcpConnection>()(
  "farstep/AddMcpConnection",
  {
    group: Api,
    client: ApiClient,
    tag: "AddMcpConnection",
    invalidates: () => [McpTag, ProjectsTag],
  },
) {}

export class RemoveMcpConnection extends UiRpc.CommandService<RemoveMcpConnection>()(
  "farstep/RemoveMcpConnection",
  {
    group: Api,
    client: ApiClient,
    tag: "RemoveMcpConnection",
    invalidates: () => [McpTag, ProjectsTag],
  },
) {}

export class CheckMcpConnection extends UiRpc.CommandService<CheckMcpConnection>()(
  "farstep/CheckMcpConnection",
  {
    group: Api,
    client: ApiClient,
    tag: "CheckMcpConnection",
    invalidates: () => [McpTag, ProjectsTag],
  },
) {}

export class FollowMcpSignIn extends UiRpc.CommandService<FollowMcpSignIn>()(
  "farstep/FollowMcpSignIn",
  { group: Api, client: ApiClient, tag: "FollowMcpSignIn", invalidates: () => [] },
) {}

export class StartMcpSignIn extends UiRpc.CommandService<StartMcpSignIn>()(
  "farstep/StartMcpSignIn",
  { group: Api, client: ApiClient, tag: "StartMcpSignIn", invalidates: () => [] },
) {}

export class ListAutomations extends UiRpc.QueryService<ListAutomations>()(
  "farstep/ListAutomations",
  {
    group: Api,
    client: ApiClient,
    tag: "ListAutomations",
    tags: [AutomationsTag, ShownTag],
    staleTime: "10 seconds",
    refetchInterval: "30 seconds",
  },
) {}

export class SetAutomationEnabled extends UiRpc.CommandService<SetAutomationEnabled>()(
  "farstep/SetAutomationEnabled",
  {
    group: Api,
    client: ApiClient,
    tag: "SetAutomationEnabled",
    invalidates: () => [AutomationsTag],
  },
) {}

export class GetErrorAddress extends UiRpc.CommandService<GetErrorAddress>()(
  "farstep/GetErrorAddress",
  { group: Api, client: ApiClient, tag: "GetErrorAddress", invalidates: () => [] },
) {}

/* Issues. */

export class ListIssues extends UiRpc.QueryService<ListIssues>()("farstep/ListIssues", {
  group: Api,
  client: ApiClient,
  tag: "ListIssues",
  tags: [IssuesTag],
  staleTime: "10 seconds",
  refetchInterval: "30 seconds",
}) {}

export class SaveIssue extends UiRpc.CommandService<SaveIssue>()("farstep/SaveIssue", {
  group: Api,
  client: ApiClient,
  tag: "SaveIssue",
  invalidates: () => [IssuesTag],
}) {}

export class SetIssueState extends UiRpc.CommandService<SetIssueState>()("farstep/SetIssueState", {
  group: Api,
  client: ApiClient,
  tag: "SetIssueState",
  invalidates: () => [IssuesTag],
}) {}

export class DeleteIssue extends UiRpc.CommandService<DeleteIssue>()("farstep/DeleteIssue", {
  group: Api,
  client: ApiClient,
  tag: "DeleteIssue",
  invalidates: () => [IssuesTag],
}) {}

export class StartIssue extends UiRpc.CommandService<StartIssue>()("farstep/StartIssue", {
  group: Api,
  client: ApiClient,
  tag: "StartIssue",
  invalidates: () => [IssuesTag, ThreadsTag],
}) {}

/* Workflows. */

export class ListWorkflows extends UiRpc.QueryService<ListWorkflows>()("farstep/ListWorkflows", {
  group: Api,
  client: ApiClient,
  tag: "ListWorkflows",
  tags: [WorkflowsTag],
  staleTime: "5 seconds",
  // Each open project chat asks, so it asks often only while a run works.
  refetchInterval: (list) =>
    AsyncResult.isSuccess(list) && list.value.runs.some(({ state }) => state === "running")
      ? "5 seconds"
      : "30 seconds",
}) {}

export class RunWorkflow extends UiRpc.CommandService<RunWorkflow>()("farstep/RunWorkflow", {
  group: Api,
  client: ApiClient,
  tag: "RunWorkflow",
  invalidates: () => [WorkflowsTag, ThreadsTag],
}) {}

export class StopWorkflow extends UiRpc.CommandService<StopWorkflow>()("farstep/StopWorkflow", {
  group: Api,
  client: ApiClient,
  tag: "StopWorkflow",
  invalidates: () => [WorkflowsTag, ThreadsTag],
}) {}

export class SaveWorkflow extends UiRpc.CommandService<SaveWorkflow>()("farstep/SaveWorkflow", {
  group: Api,
  client: ApiClient,
  tag: "SaveWorkflow",
  invalidates: () => [WorkflowsTag],
}) {}

export class DeleteWorkflow extends UiRpc.CommandService<DeleteWorkflow>()(
  "farstep/DeleteWorkflow",
  {
    group: Api,
    client: ApiClient,
    tag: "DeleteWorkflow",
    invalidates: () => [WorkflowsTag],
  },
) {}

/* Principles. */

export const PrinciplesTag = Query.Tag("principles");

export class GetPrinciples extends UiRpc.QueryService<GetPrinciples>()("farstep/GetPrinciples", {
  group: Api,
  client: ApiClient,
  tag: "GetPrinciples",
  tags: [PrinciplesTag],
  staleTime: "5 minutes",
}) {}

export class AnswerPrinciples extends UiRpc.CommandService<AnswerPrinciples>()(
  "farstep/AnswerPrinciples",
  {
    group: Api,
    client: ApiClient,
    tag: "AnswerPrinciples",
    invalidates: () => [PrinciplesTag, ThreadsTag],
  },
) {}

/* Project storage. */

export const FilesTag = Query.Tag("files");

export class ListFiles extends UiRpc.QueryService<ListFiles>()("farstep/ListFiles", {
  group: Api,
  client: ApiClient,
  tag: "ListFiles",
  tags: [FilesTag],
  staleTime: "10 seconds",
}) {}

/* The owner's preferences and response style. */

export const PreferencesTag = Query.Tag("preferences");

export class GetPreferences extends UiRpc.QueryService<GetPreferences>()("farstep/GetPreferences", {
  group: Api,
  client: ApiClient,
  tag: "GetPreferences",
  tags: [PreferencesTag],
  staleTime: "1 minute",
}) {}

export class SavePreferences extends UiRpc.CommandService<SavePreferences>()(
  "farstep/SavePreferences",
  { group: Api, client: ApiClient, tag: "SavePreferences", invalidates: () => [PreferencesTag] },
) {}

export class NoteTimeZone extends UiRpc.CommandService<NoteTimeZone>()("farstep/NoteTimeZone", {
  group: Api,
  client: ApiClient,
  tag: "NoteTimeZone",
}) {}

export const PlanUsageTag = Query.Tag("plan-usage");

export class ListPlanUsage extends UiRpc.QueryService<ListPlanUsage>()("farstep/ListPlanUsage", {
  group: Api,
  client: ApiClient,
  tag: "ListPlanUsage",
  tags: [PlanUsageTag, ShownTag],
  staleTime: "1 minute",
  persist: true,
  refetchInterval: "5 minutes",
}) {}

/** Read every plan's usage again now; the query then shows the new readings. */
export class RefreshPlanUsage extends UiRpc.CommandService<RefreshPlanUsage>()(
  "farstep/RefreshPlanUsage",
  { group: Api, client: ApiClient, tag: "ListPlanUsage", invalidates: () => [PlanUsageTag] },
) {}

/* Which models the pickers offer. */

export const ModelSettingsTag = Query.Tag("model-settings");

export class GetModelSettings extends UiRpc.QueryService<GetModelSettings>()(
  "farstep/GetModelSettings",
  {
    group: Api,
    client: ApiClient,
    tag: "GetModelSettings",
    tags: [ModelSettingsTag],
    staleTime: "1 minute",
    persist: true,
  },
) {}

/** The effort levels of each model, which change only with the server. */
export class ListModelEfforts extends UiRpc.QueryService<ListModelEfforts>()(
  "farstep/ListModelEfforts",
  {
    group: Api,
    client: ApiClient,
    tag: "ListModelEfforts",
    tags: [ModelSettingsTag],
    staleTime: "1 hour",
    persist: true,
  },
) {}

export const ProviderModelsTag = Query.Tag("provider-models");

/** The server keeps each provider's list, so the page reads it without asking the provider. */
export class ListProviderModels extends UiRpc.QueryService<ListProviderModels>()(
  "farstep/ListProviderModels",
  {
    group: Api,
    client: ApiClient,
    tag: "ListProviderModels",
    tags: [ProviderModelsTag],
    staleTime: "1 hour",
  },
) {}

/** Reads a provider's list again (`refresh: true`), then reloads the page's copy. */
export class RefreshProviderModels extends UiRpc.CommandService<RefreshProviderModels>()(
  "farstep/RefreshProviderModels",
  {
    group: Api,
    client: ApiClient,
    tag: "ListProviderModels",
    invalidates: () => [ProviderModelsTag],
  },
) {}

/** A card's facts read again from their source (`ui/LiveCard.ts`). */
export class RefreshCard extends UiRpc.CommandService<RefreshCard>()("farstep/RefreshCard", {
  group: Api,
  client: ApiClient,
  tag: "RefreshCard",
}) {}

export class SaveModelSettings extends UiRpc.CommandService<SaveModelSettings>()(
  "farstep/SaveModelSettings",
  {
    group: Api,
    client: ApiClient,
    tag: "SaveModelSettings",
    // Each save is the whole list: the page shows it at once, and saves go out in order.
    mode: "queue",
    optimistic: ({ settings }) => [GetModelSettings.patch({}, () => settings)],
    invalidates: () => [ModelSettingsTag],
  },
) {}

export class ListUsage extends UiRpc.QueryService<ListUsage>()("farstep/ListUsage", {
  group: Api,
  client: ApiClient,
  tag: "ListUsage",
  tags: [ShownTag],
  staleTime: "1 minute",
  persist: true,
}) {}

export class ListRuns extends UiRpc.QueryService<ListRuns>()("farstep/ListRuns", {
  group: Api,
  client: ApiClient,
  tag: "ListRuns",
  tags: [],
  staleTime: "10 seconds",
  refetchInterval: "20 seconds",
}) {}

/** Not kept on the device: the prompt can hold private text. */
export class InspectThread extends UiRpc.QueryService<InspectThread>()("farstep/InspectThread", {
  group: Api,
  client: ApiClient,
  tag: "InspectThread",
  tags: [ShownTag],
  staleTime: "5 seconds",
  refetchInterval: "10 seconds",
}) {}

export class ListThreadSpend extends UiRpc.QueryService<ListThreadSpend>()(
  "farstep/ListThreadSpend",
  {
    group: Api,
    client: ApiClient,
    tag: "ListThreadSpend",
    tags: [],
    staleTime: "30 seconds",
    persist: true,
  },
) {}

/* The project's .claude folder: skills, subagents, commands, hooks and plugins. */

export const CustomizationsTag = Query.Tag("customizations");

export class ListCustomizations extends UiRpc.QueryService<ListCustomizations>()(
  "farstep/ListCustomizations",
  {
    group: Api,
    client: ApiClient,
    tag: "ListCustomizations",
    // Any file change can be a .claude change.
    tags: [CustomizationsTag, FilesTag],
    staleTime: "10 seconds",
  },
) {}

export class ListAgentEdits extends UiRpc.QueryService<ListAgentEdits>()("farstep/ListAgentEdits", {
  group: Api,
  client: ApiClient,
  tag: "ListAgentEdits",
  tags: [CustomizationsTag, ShownTag],
  staleTime: "5 seconds",
  refetchInterval: "20 seconds",
}) {}

export class DecideAgentEdit extends UiRpc.CommandService<DecideAgentEdit>()(
  "farstep/DecideAgentEdit",
  {
    group: Api,
    client: ApiClient,
    tag: "DecideAgentEdit",
    // It can change a file or the project's instructions.
    invalidates: () => [CustomizationsTag, FilesTag, ProjectsTag, InboxTag],
  },
) {}

export class WriteTextFile extends UiRpc.CommandService<WriteTextFile>()("farstep/WriteTextFile", {
  group: Api,
  client: ApiClient,
  tag: "WriteTextFile",
  invalidates: () => [FilesTag],
}) {}

export class PinFile extends UiRpc.CommandService<PinFile>()("farstep/PinFile", {
  group: Api,
  client: ApiClient,
  tag: "PinFile",
  invalidates: () => [FilesTag],
}) {}

export class DeleteFile extends UiRpc.CommandService<DeleteFile>()("farstep/DeleteFile", {
  group: Api,
  client: ApiClient,
  tag: "DeleteFile",
  invalidates: () => [FilesTag],
}) {}

export class AnswerMcpInput extends UiRpc.CommandService<AnswerMcpInput>()(
  "farstep/AnswerMcpInput",
  { group: Api, client: ApiClient, tag: "AnswerMcpInput", invalidates: () => [ThreadsTag] },
) {}

export class GetMcpApp extends UiRpc.QueryService<GetMcpApp>()("farstep/GetMcpApp", {
  group: Api,
  client: ApiClient,
  tag: "GetMcpApp",
  tags: [ShownTag],
  staleTime: "1 hour",
}) {}

/** Prompts and resources of a thread's MCP servers, for the composer menus. */
export class ListMcpCatalog extends UiRpc.QueryService<ListMcpCatalog>()("farstep/ListMcpCatalog", {
  group: Api,
  client: ApiClient,
  tag: "ListMcpCatalog",
  tags: [],
  staleTime: "1 minute",
}) {}

export class GetMcpPrompt extends UiRpc.CommandService<GetMcpPrompt>()("farstep/GetMcpPrompt", {
  group: Api,
  client: ApiClient,
  tag: "GetMcpPrompt",
}) {}

export class CompleteMcpArgument extends UiRpc.CommandService<CompleteMcpArgument>()(
  "farstep/CompleteMcpArgument",
  { group: Api, client: ApiClient, tag: "CompleteMcpArgument" },
) {}

export const ControlsTag = Query.Tag("controls");

export class GetControls extends UiRpc.QueryService<GetControls>()("farstep/GetControls", {
  group: Api,
  client: ApiClient,
  tag: "GetControls",
  tags: [ControlsTag, ShownTag],
  staleTime: "10 seconds",
  // The project chat can change what a thread beside it runs at.
  refetchInterval: "20 seconds",
}) {}

export class SetControls extends UiRpc.CommandService<SetControls>()("farstep/SetControls", {
  group: Api,
  client: ApiClient,
  tag: "SetControls",
  // A project keeps its efforts itself.
  invalidates: () => [ControlsTag, ProjectsTag],
}) {}

/** The one notice about tools on Allow since before auto mode checked calls. */
export class GetAutoNotice extends UiRpc.QueryService<GetAutoNotice>()("farstep/GetAutoNotice", {
  group: Api,
  client: ApiClient,
  tag: "GetAutoNotice",
  tags: [ControlsTag],
  staleTime: "5 minutes",
}) {}

export class AnswerAutoNotice extends UiRpc.CommandService<AnswerAutoNotice>()(
  "farstep/AnswerAutoNotice",
  { group: Api, client: ApiClient, tag: "AnswerAutoNotice", invalidates: () => [ControlsTag] },
) {}

export class AnswerApproval extends UiRpc.CommandService<AnswerApproval>()(
  "farstep/AnswerApproval",
  {
    group: Api,
    client: ApiClient,
    tag: "AnswerApproval",
    // A yes to a merge puts the change in the queue.
    invalidates: () => [ThreadsTag, MergesTag],
  },
) {}

/* The GitHub App. */

export const GitHubTag = Query.Tag("github");

export class GetGitHub extends UiRpc.QueryService<GetGitHub>()("farstep/GetGitHub", {
  group: Api,
  client: ApiClient,
  tag: "GetGitHub",
  tags: [GitHubTag, ShownTag],
  staleTime: "5 seconds",
  // The owner comes back from GitHub to this page: show the new App and installs.
  refetchInterval: "10 seconds",
}) {}

export class StartGitHubApp extends UiRpc.CommandService<StartGitHubApp>()(
  "farstep/StartGitHubApp",
  { group: Api, client: ApiClient, tag: "StartGitHubApp", invalidates: () => [] },
) {}

export class RefreshGitHub extends UiRpc.CommandService<RefreshGitHub>()("farstep/RefreshGitHub", {
  group: Api,
  client: ApiClient,
  tag: "RefreshGitHub",
  invalidates: () => [GitHubTag],
}) {}

/** The repositories agents may use. Back from GitHub in this tab, a stale list loads again. */
export class ListGitHubRepos extends UiRpc.QueryService<ListGitHubRepos>()(
  "farstep/ListGitHubRepos",
  {
    group: Api,
    client: ApiClient,
    tag: "ListGitHubRepos",
    tags: [GitHubTag, ShownTag],
    staleTime: "10 seconds",
  },
) {}

export class FindGitHubRepo extends UiRpc.QueryService<FindGitHubRepo>()("farstep/FindGitHubRepo", {
  group: Api,
  client: ApiClient,
  tag: "FindGitHubRepo",
  tags: [GitHubTag, ShownTag],
  staleTime: "10 seconds",
}) {}

export class ForgetGitHubApp extends UiRpc.CommandService<ForgetGitHubApp>()(
  "farstep/ForgetGitHubApp",
  { group: Api, client: ApiClient, tag: "ForgetGitHubApp", invalidates: () => [GitHubTag] },
) {}

/* The other Git hosts: GitHub Enterprise and GitLab. */

export const GitHostsTag = Query.Tag("git-hosts");

export class ListGitHosts extends UiRpc.QueryService<ListGitHosts>()("farstep/ListGitHosts", {
  group: Api,
  client: ApiClient,
  tag: "ListGitHosts",
  tags: [GitHostsTag],
  staleTime: "30 seconds",
}) {}

export class ConnectGitHost extends UiRpc.CommandService<ConnectGitHost>()(
  "farstep/ConnectGitHost",
  { group: Api, client: ApiClient, tag: "ConnectGitHost", invalidates: () => [GitHostsTag] },
) {}

export class ForgetGitHost extends UiRpc.CommandService<ForgetGitHost>()("farstep/ForgetGitHost", {
  group: Api,
  client: ApiClient,
  tag: "ForgetGitHost",
  invalidates: () => [GitHostsTag],
}) {}

export class ListGitHostRepos extends UiRpc.QueryService<ListGitHostRepos>()(
  "farstep/ListGitHostRepos",
  {
    group: Api,
    client: ApiClient,
    tag: "ListGitHostRepos",
    tags: [GitHostsTag, ShownTag],
    staleTime: "10 seconds",
  },
) {}

export class FindGitHostRepo extends UiRpc.QueryService<FindGitHostRepo>()(
  "farstep/FindGitHostRepo",
  {
    group: Api,
    client: ApiClient,
    tag: "FindGitHostRepo",
    tags: [GitHostsTag, ShownTag],
    staleTime: "10 seconds",
  },
) {}

/* Linear. */

export const LinearTag = Query.Tag("linear");

export class GetLinear extends UiRpc.QueryService<GetLinear>()("farstep/GetLinear", {
  group: Api,
  client: ApiClient,
  tag: "GetLinear",
  tags: [LinearTag, ShownTag],
  staleTime: "5 seconds",
  // The owner comes back from Linear's consent page to this one: show the workspace.
  refetchInterval: "10 seconds",
}) {}

export class SaveLinearApp extends UiRpc.CommandService<SaveLinearApp>()("farstep/SaveLinearApp", {
  group: Api,
  client: ApiClient,
  tag: "SaveLinearApp",
  invalidates: () => [LinearTag],
}) {}

export class StartLinearSignIn extends UiRpc.CommandService<StartLinearSignIn>()(
  "farstep/StartLinearSignIn",
  { group: Api, client: ApiClient, tag: "StartLinearSignIn", invalidates: () => [] },
) {}

export class SetLinearProject extends UiRpc.CommandService<SetLinearProject>()(
  "farstep/SetLinearProject",
  { group: Api, client: ApiClient, tag: "SetLinearProject", invalidates: () => [LinearTag] },
) {}

export class MovedLinearApp extends UiRpc.CommandService<MovedLinearApp>()(
  "farstep/MovedLinearApp",
  { group: Api, client: ApiClient, tag: "MovedLinearApp", invalidates: () => [LinearTag] },
) {}

export class ForgetLinear extends UiRpc.CommandService<ForgetLinear>()("farstep/ForgetLinear", {
  group: Api,
  client: ApiClient,
  tag: "ForgetLinear",
  invalidates: () => [LinearTag],
}) {}

export const CloudflareTag = Query.Tag("cloudflare");

export const CloudflareCostTag = Query.Tag("cloudflare-cost");

export class GetCloudflare extends UiRpc.QueryService<GetCloudflare>()("farstep/GetCloudflare", {
  group: Api,
  client: ApiClient,
  tag: "GetCloudflare",
  tags: [CloudflareTag, ShownTag],
  staleTime: "10 seconds",
}) {}

export class ConnectCloudflare extends UiRpc.CommandService<ConnectCloudflare>()(
  "farstep/ConnectCloudflare",
  {
    group: Api,
    client: ApiClient,
    tag: "ConnectCloudflare",
    // One token can serve both.
    invalidates: () => [CloudflareTag, CloudflareCostTag],
  },
) {}

export class DisconnectCloudflare extends UiRpc.CommandService<DisconnectCloudflare>()(
  "farstep/DisconnectCloudflare",
  {
    group: Api,
    client: ApiClient,
    tag: "DisconnectCloudflare",
    // One token can serve both.
    invalidates: () => [CloudflareTag, CloudflareCostTag],
  },
) {}

export class GetCloudflareCost extends UiRpc.QueryService<GetCloudflareCost>()(
  "farstep/GetCloudflareCost",
  {
    group: Api,
    client: ApiClient,
    tag: "GetCloudflareCost",
    tags: [CloudflareCostTag, ShownTag],
    staleTime: "5 minutes",
  },
) {}

/** Read the usage again now; the query then shows the new report. */
export class RefreshCloudflareCost extends UiRpc.CommandService<RefreshCloudflareCost>()(
  "farstep/RefreshCloudflareCost",
  {
    group: Api,
    client: ApiClient,
    tag: "GetCloudflareCost",
    invalidates: () => [CloudflareCostTag],
  },
) {}

export class ConnectCloudflareCost extends UiRpc.CommandService<ConnectCloudflareCost>()(
  "farstep/ConnectCloudflareCost",
  {
    group: Api,
    client: ApiClient,
    tag: "ConnectCloudflareCost",
    invalidates: () => [CloudflareCostTag],
  },
) {}

export class DisconnectCloudflareCost extends UiRpc.CommandService<DisconnectCloudflareCost>()(
  "farstep/DisconnectCloudflareCost",
  {
    group: Api,
    client: ApiClient,
    tag: "DisconnectCloudflareCost",
    invalidates: () => [CloudflareCostTag],
  },
) {}

const UpdateTag = Query.Tag("update");

/** The version of this Farstep, and an update that goes on. The server is away for a moment then. */
export class GetUpdate extends UiRpc.QueryService<GetUpdate>()("farstep/GetUpdate", {
  group: Api,
  client: ApiClient,
  tag: "GetUpdate",
  tags: [UpdateTag],
  staleTime: "30 seconds",
  refetchInterval: (result) => {
    const state = Option.getOrNull(AsyncResult.value(result))?.run?.state;

    return state === "approve" || state === "working" ? "3 seconds" : "30 minutes";
  },
}) {}

export class LookForUpdate extends UiRpc.CommandService<LookForUpdate>()("farstep/LookForUpdate", {
  group: Api,
  client: ApiClient,
  tag: "GetUpdate",
  invalidates: () => [UpdateTag],
}) {}

export class StartUpdate extends UiRpc.CommandService<StartUpdate>()("farstep/StartUpdate", {
  group: Api,
  client: ApiClient,
  tag: "StartUpdate",
  invalidates: () => [UpdateTag],
}) {}

export class KeepUpdateSignIn extends UiRpc.CommandService<KeepUpdateSignIn>()(
  "farstep/KeepUpdateSignIn",
  {
    group: Api,
    client: ApiClient,
    tag: "KeepUpdateSignIn",
    invalidates: () => [UpdateTag],
  },
) {}

export class CancelUpdate extends UiRpc.CommandService<CancelUpdate>()("farstep/CancelUpdate", {
  group: Api,
  client: ApiClient,
  tag: "CancelUpdate",
  invalidates: () => [UpdateTag],
}) {}

/** The review pane's diff. It changes only when the branch gets a push, so it refetches on demand. */
export const DiffTag = Query.Tag("diff");

export class SuggestNext extends UiRpc.QueryService<SuggestNext>()("farstep/SuggestNext", {
  group: Api,
  client: ApiClient,
  tag: "SuggestNext",
  staleTime: "1 day",
}) {}

export class ListRepoFiles extends UiRpc.QueryService<ListRepoFiles>()("farstep/ListRepoFiles", {
  group: Api,
  client: ApiClient,
  tag: "ListRepoFiles",
  staleTime: "5 minutes",
}) {}

export class GetThreadDiff extends UiRpc.QueryService<GetThreadDiff>()("farstep/GetThreadDiff", {
  group: Api,
  client: ApiClient,
  tag: "GetThreadDiff",
  tags: [DiffTag, ShownTag],
  staleTime: "30 seconds",
}) {}

/** The same call for the page of a change, which shows new commits by itself. */
export class GetChangeAbout extends UiRpc.QueryService<GetChangeAbout>()("farstep/GetChangeAbout", {
  group: Api,
  client: ApiClient,
  tag: "GetThreadDiff",
  tags: [DiffTag, ShownTag],
  staleTime: "20 seconds",
  refetchInterval: "60 seconds",
}) {}

export class SendReview extends Command.Service<SendReview>()("farstep/SendReview", {
  args: {
    threadId: ThreadId,
    comments: Schema.Array(ReviewComment),
    note: Schema.String,
    repository: Schema.optional(Schema.String),
    change: Schema.optional(Schema.String),
    page: Schema.optional(Schema.Array(BrowserComment)),
  },
  success: Schema.Void,
  error: Schema.String,
  invalidates: () => [ThreadsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return (review) =>
        sendOnce(JSON.stringify(review), (requestId) =>
          client.SendReview({ ...review, requestId }),
        ).pipe(Effect.mapError(() => "The review was not sent."));
    }),
  );
}

/* ---------- review agents ---------- */

/** What the review agents found in one thread's change. A review runs for minutes. */
export class ListReviews extends UiRpc.QueryService<ListReviews>()("farstep/ListReviews", {
  group: Api,
  client: ApiClient,
  tag: "ListReviews",
  tags: [ReviewsTag],
  staleTime: "3 seconds",
  refetchInterval: "6 seconds",
}) {}

export class ListReviewAgents extends UiRpc.QueryService<ListReviewAgents>()(
  "farstep/ListReviewAgents",
  {
    group: Api,
    client: ApiClient,
    tag: "ListReviewAgents",
    tags: [ReviewsTag, ShownTag],
    staleTime: "10 seconds",
  },
) {}

export class StartReview extends UiRpc.CommandService<StartReview>()("farstep/StartReview", {
  group: Api,
  client: ApiClient,
  tag: "StartReview",
  invalidates: () => [ReviewsTag],
}) {}

export class SetFinding extends UiRpc.CommandService<SetFinding>()("farstep/SetFinding", {
  group: Api,
  client: ApiClient,
  tag: "SetFinding",
  invalidates: () => [ReviewsTag],
}) {}

export class SaveReviewAgent extends UiRpc.CommandService<SaveReviewAgent>()(
  "farstep/SaveReviewAgent",
  {
    group: Api,
    client: ApiClient,
    tag: "SaveReviewAgent",
    invalidates: () => [ReviewsTag],
  },
) {}

/* ---------- pages that explain a change ---------- */

/** One is made in minutes. */
export class ListExplanations extends UiRpc.QueryService<ListExplanations>()(
  "farstep/ListExplanations",
  {
    group: Api,
    client: ApiClient,
    tag: "ListExplanations",
    tags: [ReviewsTag],
    staleTime: "3 seconds",
    refetchInterval: "6 seconds",
  },
) {}

export class ExplainChange extends UiRpc.CommandService<ExplainChange>()("farstep/ExplainChange", {
  group: Api,
  client: ApiClient,
  tag: "ExplainChange",
  invalidates: () => [ReviewsTag, ArtifactsTag],
}) {}

/* ---------- people ---------- */

export const MeTag = Query.Tag("me");
export const MembersTag = Query.Tag("members");
export const TeamSpendTag = Query.Tag("team-spend");
export const DevicesTag = Query.Tag("devices");
export const PasskeysTag = Query.Tag("passkeys");
export const AuthSettingsTag = Query.Tag("auth-settings");

export class GetMe extends UiRpc.QueryService<GetMe>()("farstep/GetMe", {
  group: Api,
  client: ApiClient,
  tag: "GetMe",
  tags: [MeTag, MembersTag],
  staleTime: "60 seconds",
  persist: true,
}) {}

export class UpdateMe extends UiRpc.CommandService<UpdateMe>()("farstep/UpdateMe", {
  group: Api,
  client: ApiClient,
  tag: "UpdateMe",
  invalidates: () => [MeTag, MembersTag],
}) {}

export class ListDevices extends UiRpc.QueryService<ListDevices>()("farstep/ListDevices", {
  group: Api,
  client: ApiClient,
  tag: "ListDevices",
  tags: [DevicesTag],
  staleTime: "30 seconds",
}) {}

export class RevokeDevice extends UiRpc.CommandService<RevokeDevice>()("farstep/RevokeDevice", {
  group: Api,
  client: ApiClient,
  tag: "RevokeDevice",
  invalidates: () => [DevicesTag],
}) {}

export class SetAgentProjects extends UiRpc.CommandService<SetAgentProjects>()(
  "farstep/SetAgentProjects",
  { group: Api, client: ApiClient, tag: "SetAgentProjects", invalidates: () => [DevicesTag] },
) {}

export class NewDeviceToken extends UiRpc.CommandService<NewDeviceToken>()(
  "farstep/NewDeviceToken",
  { group: Api, client: ApiClient, tag: "NewDeviceToken", invalidates: () => [DevicesTag] },
) {}

export class ListPasskeys extends UiRpc.QueryService<ListPasskeys>()("farstep/ListPasskeys", {
  group: Api,
  client: ApiClient,
  tag: "ListPasskeys",
  tags: [PasskeysTag],
  staleTime: "30 seconds",
}) {}

export class DeletePasskey extends UiRpc.CommandService<DeletePasskey>()("farstep/DeletePasskey", {
  group: Api,
  client: ApiClient,
  tag: "DeletePasskey",
  invalidates: () => [PasskeysTag, MeTag, MembersTag],
}) {}

export class ListMembers extends UiRpc.QueryService<ListMembers>()("farstep/ListMembers", {
  group: Api,
  client: ApiClient,
  tag: "ListMembers",
  tags: [MembersTag],
  staleTime: "15 seconds",
}) {}

/** Everyone on this Farstep, to pick who a shared project is for. */
export class ListPeople extends UiRpc.QueryService<ListPeople>()("farstep/ListPeople", {
  group: Api,
  client: ApiClient,
  tag: "ListPeople",
  tags: [MembersTag],
  staleTime: "30 seconds",
}) {}

/** What the shared projects cost the organization this month. */
export class GetTeamSpend extends UiRpc.QueryService<GetTeamSpend>()("farstep/GetTeamSpend", {
  group: Api,
  client: ApiClient,
  tag: "GetTeamSpend",
  tags: [TeamSpendTag],
  staleTime: "15 seconds",
}) {}

export class SetTeamLimit extends UiRpc.CommandService<SetTeamLimit>()("farstep/SetTeamLimit", {
  group: Api,
  client: ApiClient,
  tag: "SetTeamLimit",
  invalidates: () => [TeamSpendTag],
}) {}

export class InviteMember extends UiRpc.CommandService<InviteMember>()("farstep/InviteMember", {
  group: Api,
  client: ApiClient,
  tag: "InviteMember",
  invalidates: () => [MembersTag],
}) {}

export class NewInviteLink extends UiRpc.CommandService<NewInviteLink>()("farstep/NewInviteLink", {
  group: Api,
  client: ApiClient,
  tag: "NewInviteLink",
  invalidates: () => [MembersTag],
}) {}

export class SetMemberRole extends UiRpc.CommandService<SetMemberRole>()("farstep/SetMemberRole", {
  group: Api,
  client: ApiClient,
  tag: "SetMemberRole",
  invalidates: () => [MembersTag],
}) {}

export class RemoveMember extends UiRpc.CommandService<RemoveMember>()("farstep/RemoveMember", {
  group: Api,
  client: ApiClient,
  tag: "RemoveMember",
  invalidates: () => [MembersTag],
}) {}

export class GetAuthSettings extends UiRpc.QueryService<GetAuthSettings>()(
  "farstep/GetAuthSettings",
  {
    group: Api,
    client: ApiClient,
    tag: "GetAuthSettings",
    tags: [AuthSettingsTag],
    staleTime: "30 seconds",
  },
) {}

export class SaveAuthProvider extends UiRpc.CommandService<SaveAuthProvider>()(
  "farstep/SaveAuthProvider",
  {
    group: Api,
    client: ApiClient,
    tag: "SaveAuthProvider",
    invalidates: () => [AuthSettingsTag],
  },
) {}

export class RemoveAuthOrigin extends UiRpc.CommandService<RemoveAuthOrigin>()(
  "farstep/RemoveAuthOrigin",
  {
    group: Api,
    client: ApiClient,
    tag: "RemoveAuthOrigin",
    invalidates: () => [AuthSettingsTag],
  },
) {}

/* ---------- the workspace browser ---------- */

export const BrowserTag = Query.Tag("browser");

export class GetBrowser extends UiRpc.QueryService<GetBrowser>()("farstep/GetBrowser", {
  group: Api,
  client: ApiClient,
  tag: "GetBrowser",
  tags: [BrowserTag],
  staleTime: "2 seconds",
  refetchInterval: "5 seconds",
}) {}

export class StartBrowser extends UiRpc.CommandService<StartBrowser>()("farstep/StartBrowser", {
  group: Api,
  client: ApiClient,
  tag: "StartBrowser",
  invalidates: () => [BrowserTag],
}) {}

export class SetBrowserController extends UiRpc.CommandService<SetBrowserController>()(
  "farstep/SetBrowserController",
  {
    group: Api,
    client: ApiClient,
    tag: "SetBrowserController",
    invalidates: () => [BrowserTag, ThreadsTag],
  },
) {}

/** The next screen picture: a long poll the panel repeats while it is open. */
export class FetchBrowserFrame extends UiRpc.CommandService<FetchBrowserFrame>()(
  "farstep/FetchBrowserFrame",
  { group: Api, client: ApiClient, tag: "GetBrowserFrame", invalidates: () => [] },
) {}

export class SendBrowserInput extends UiRpc.CommandService<SendBrowserInput>()(
  "farstep/SendBrowserInput",
  { group: Api, client: ApiClient, tag: "SendBrowserInput", invalidates: () => [] },
) {}

/** What is at a point of the page (`GetBrowser` with `at`). */
export class FindBrowserElement extends UiRpc.CommandService<FindBrowserElement>()(
  "farstep/FindBrowserElement",
  { group: Api, client: ApiClient, tag: "GetBrowser", invalidates: () => [] },
) {}
