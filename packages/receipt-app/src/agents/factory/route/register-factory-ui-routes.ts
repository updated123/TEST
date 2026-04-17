import type { Hono } from "hono";

import { html, json } from "../../../framework/http";
import {
  buildFactoryWorkbenchShellSnapshot,
  factoryWorkbenchBoardResponse,
  factoryWorkbenchBackgroundRootResponse,
  factoryWorkbenchBlockIsland,
  factoryWorkbenchChatBody,
  factoryWorkbenchChatIsland,
  factoryWorkbenchChatShell,
  factoryWorkbenchChatShellResponse,
  factoryWorkbenchFocusIsland,
  factoryWorkbenchRailIsland,
  factoryWorkbenchSelectionResponse,
  factoryWorkbenchShell,
  factoryWorkbenchWorkspaceIsland,
  type FactoryWorkbenchHeaderIslandModel,
} from "../../../views/factory/workbench/page";
import type { FactoryWorkbenchPageModel } from "../../../views/factory-models";
import { buildWorkbenchLink } from "./navigation";
import {
  normalizedWorkbenchDetailTab,
  normalizedWorkbenchInspectorTab,
  requestedProfileId,
  requestedWorkbenchDetailTab,
  requestedWorkbenchFilter,
} from "./params";
import {
  readWorkbenchRequest,
  shouldRedirectWorkbenchRequest,
  type FactoryWorkbenchRequestState,
} from "./workbench-request";

type RouteWrap = <T>(
  fn: () => Promise<T>,
  render: (value: T) => Response,
) => Promise<Response>;

type WorkbenchRequestModel = {
  readonly request: FactoryWorkbenchRequestState;
  readonly model: FactoryWorkbenchPageModel;
  readonly envelope?: import("../../../views/factory-models").WorkbenchVersionEnvelope;
};

type WorkbenchRequestWorkspaceModel = {
  readonly request: FactoryWorkbenchRequestState;
  readonly model: FactoryWorkbenchPageModel["workspace"];
};

type WorkbenchRequestChatModel = {
  readonly request: FactoryWorkbenchRequestState;
  readonly model: FactoryWorkbenchPageModel["chat"];
};

type WorkbenchRequestChatShellModel = {
  readonly request: FactoryWorkbenchRequestState;
  readonly workspace: FactoryWorkbenchPageModel["workspace"];
  readonly chat: FactoryWorkbenchPageModel["chat"];
};

type WorkbenchRequestSelectionModel = {
  readonly request: FactoryWorkbenchRequestState;
  readonly header: FactoryWorkbenchHeaderIslandModel;
  readonly workspace: FactoryWorkbenchPageModel["workspace"];
  readonly chat: FactoryWorkbenchPageModel["chat"];
  readonly envelope?: import("../../../views/factory-models").WorkbenchVersionEnvelope;
};

type WorkbenchRequestBoardModel = {
  readonly request: FactoryWorkbenchRequestState;
  readonly header: FactoryWorkbenchHeaderIslandModel;
  readonly workspace: FactoryWorkbenchPageModel["workspace"];
  readonly envelope: import("../../../views/factory-models").WorkbenchVersionEnvelope;
};

type WorkbenchRequestFocusModel = {
  readonly request: FactoryWorkbenchRequestState;
  readonly workspace: FactoryWorkbenchPageModel["workspace"];
  readonly envelope: import("../../../views/factory-models").WorkbenchVersionEnvelope;
};

type WorkbenchRequestChatBodyModel = {
  readonly request: FactoryWorkbenchRequestState;
  readonly workspace: FactoryWorkbenchPageModel["workspace"];
  readonly chat: FactoryWorkbenchPageModel["chat"];
  readonly envelope: import("../../../views/factory-models").WorkbenchVersionEnvelope;
};

type ServerTimingCollector = {
  readonly measure: <T>(name: string, run: () => Promise<T> | T) => Promise<T>;
  readonly apply: (response: Response) => Response;
};

const createServerTimingCollector = (): ServerTimingCollector => {
  const metrics: Array<{ name: string; durationMs: number }> = [];
  return {
    measure: async <T>(name: string, run: () => Promise<T> | T): Promise<T> => {
      const startedAt = performance.now();
      try {
        return await run();
      } finally {
        metrics.push({
          name,
          durationMs: Math.max(0, performance.now() - startedAt),
        });
      }
    },
    apply: (response: Response): Response => {
      if (metrics.length === 0) return response;
      const headers = new Headers(response.headers);
      headers.set(
        "Server-Timing",
        metrics.map((metric) => `${metric.name};dur=${metric.durationMs.toFixed(1)}`).join(", "),
      );
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    },
  };
};

const routeContextForWorkspace = (
  request: FactoryWorkbenchRequestState,
  model: FactoryWorkbenchPageModel["workspace"],
) => ({
  shellBase: request.shellBase,
  profileId: model.activeProfileId,
  chatId: model.chatId,
  objectiveId: model.objectiveId,
  inspectorTab: normalizedWorkbenchInspectorTab(request.inspectorTab),
  detailTab: model.detailTab,
  page: model.page,
  focusKind: model.focusKind,
  focusId: model.focusId,
  filter: model.filter,
});

const routeContextForChat = (
  request: FactoryWorkbenchRequestState,
  model: FactoryWorkbenchPageModel["chat"],
) => ({
  shellBase: request.shellBase,
  profileId: model.activeProfileId,
  chatId: model.chatId ?? request.chatId,
  objectiveId: model.objectiveId,
  inspectorTab: normalizedWorkbenchInspectorTab(request.inspectorTab),
  detailTab: normalizedWorkbenchDetailTab(request.detailTab, Boolean(model.objectiveId)),
  page: request.page,
  focusKind: request.focusKind,
  focusId: request.focusId,
  filter: request.filter,
});

export const registerFactoryUiRoutes = (input: {
  readonly app: Hono;
  readonly basePath?: "/factory" | "/factory-new";
  readonly wrap: RouteWrap;
  readonly loadWorkbenchRequestModel: (req: Request, timing?: ServerTimingCollector) => Promise<WorkbenchRequestModel>;
  readonly loadWorkbenchRequestWorkspaceModel: (req: Request, timing?: ServerTimingCollector) => Promise<WorkbenchRequestWorkspaceModel>;
  readonly loadWorkbenchRequestBoardModel: (req: Request, timing?: ServerTimingCollector) => Promise<WorkbenchRequestBoardModel>;
  readonly loadWorkbenchRequestFocusModel: (req: Request, timing?: ServerTimingCollector) => Promise<WorkbenchRequestFocusModel>;
  readonly loadWorkbenchRequestChatModel: (req: Request, timing?: ServerTimingCollector) => Promise<WorkbenchRequestChatModel>;
  readonly loadWorkbenchRequestChatShellModel: (req: Request, timing?: ServerTimingCollector) => Promise<WorkbenchRequestChatShellModel>;
  readonly loadWorkbenchRequestChatBodyModel: (req: Request, timing?: ServerTimingCollector) => Promise<WorkbenchRequestChatBodyModel>;
  readonly loadWorkbenchRequestSelectionModel: (req: Request, timing?: ServerTimingCollector) => Promise<WorkbenchRequestSelectionModel>;
}) => {
  const {
    app,
    basePath = "/factory",
    wrap,
    loadWorkbenchRequestModel,
    loadWorkbenchRequestWorkspaceModel,
    loadWorkbenchRequestBoardModel,
    loadWorkbenchRequestFocusModel,
    loadWorkbenchRequestChatModel,
    loadWorkbenchRequestChatShellModel,
    loadWorkbenchRequestChatBodyModel,
    loadWorkbenchRequestSelectionModel,
  } = input;

  const withTiming = <T>(
    load: (timing: ServerTimingCollector) => Promise<T>,
    render: (value: T) => Response,
  ) => wrap(
    async () => {
      const timing = createServerTimingCollector();
      const value = await load(timing);
      return { timing, value };
    },
    ({ timing, value }) => timing.apply(render(value)),
  );

  const isHtmxRequest = (req: Request): boolean =>
    req.headers.get("HX-Request") === "true";

  const redirectToShell = (req: Request): Response => {
    const url = new URL(req.url);
    return new Response(null, {
      status: 303,
      headers: {
        Location: `${basePath}${url.search}`,
        "Cache-Control": "no-store",
      },
    });
  };

  app.use(`${basePath}/island/*`, async (c, next): Promise<void | Response> => {
    if (!isHtmxRequest(c.req.raw)) return redirectToShell(c.req.raw);
    await next();
    c.header("Vary", "HX-Request");
  });

  app.get(`${basePath}/control`, async (c) => {
    const url = new URL(c.req.raw.url);
    return new Response(null, {
      status: 303,
      headers: {
        Location: `${basePath}${url.search}`,
        "Cache-Control": "no-store",
      },
    });
  });

  app.get(`${basePath}/workbench`, async (c) => wrap(
    async () => loadWorkbenchRequestModel(c.req.raw),
    ({ request, model }) => new Response(null, {
      status: 303,
      headers: {
        Location: buildWorkbenchLink({
          profileId: model.activeProfileId,
          chatId: model.chatId,
          objectiveId: model.objectiveId,
          inspectorTab: model.inspectorTab,
          detailTab: model.detailTab,
          page: model.page,
          filter: model.filter,
          focusKind: model.focusKind,
          focusId: model.focusId,
          basePath: request.shellBase,
        }),
        "Cache-Control": "no-store",
      },
    }),
  ));

  app.get(`${basePath}/island/workbench/background-root`, async (c) => withTiming(
    (timing) => loadWorkbenchRequestBoardModel(c.req.raw, timing),
    ({ request, header, workspace, envelope }) => html(factoryWorkbenchBackgroundRootResponse({
      header,
      workspace,
      routeContext: routeContextForWorkspace(request, workspace),
      envelope,
    })),
  ));

  app.get(`${basePath}/island/workbench/board`, async (c) => withTiming(
    (timing) => loadWorkbenchRequestBoardModel(c.req.raw, timing),
    ({ request, header, workspace, envelope }) => html(factoryWorkbenchBoardResponse({
      header,
      workspace,
      routeContext: routeContextForWorkspace(request, workspace),
      envelope,
    })),
  ));

  app.get(`${basePath}/island/workbench/block`, async (c) => withTiming(
    async (timing) => ({
      ...(await loadWorkbenchRequestWorkspaceModel(c.req.raw, timing)),
      blockKey: c.req.query("block")?.trim() || "summary",
    }),
    ({ request, model, blockKey }) => html(factoryWorkbenchBlockIsland(
      model,
      routeContextForWorkspace(request, model),
      blockKey,
    )),
  ));

  app.get(`${basePath}/island/workbench`, async (c) => withTiming(
    (timing) => loadWorkbenchRequestWorkspaceModel(c.req.raw, timing),
    ({ request, model }) => html(factoryWorkbenchWorkspaceIsland(
      model,
      routeContextForWorkspace(request, model),
    )),
  ));

  app.get(`${basePath}/island/workbench/focus`, async (c) => withTiming(
    (timing) => loadWorkbenchRequestFocusModel(c.req.raw, timing),
    ({ request, workspace, envelope }) => html(factoryWorkbenchFocusIsland(
      workspace,
      routeContextForWorkspace(request, workspace),
      envelope,
    )),
  ));

  app.get(`${basePath}/island/workbench/rail`, async (c) => withTiming(
    (timing) => loadWorkbenchRequestWorkspaceModel(c.req.raw, timing),
    ({ request, model }) => html(factoryWorkbenchRailIsland(
      model,
      routeContextForWorkspace(request, model),
    )),
  ));

  app.get(`${basePath}/island/chat`, async (c) => withTiming(
    (timing) => loadWorkbenchRequestChatModel(c.req.raw, timing),
    ({ request, model }) => html(factoryWorkbenchChatIsland(
      model,
      routeContextForChat(request, model),
    )),
  ));

  app.get(`${basePath}/island/workbench/chat-shell`, async (c) => withTiming(
    (timing) => loadWorkbenchRequestChatShellModel(c.req.raw, timing),
    ({ request, workspace, chat }) => html(factoryWorkbenchChatShellResponse(
      workspace,
      chat,
      routeContextForWorkspace(request, workspace),
    )),
  ));

  app.get(`${basePath}/island/workbench/chat-pane`, async (c) => withTiming(
    (timing) => loadWorkbenchRequestChatShellModel(c.req.raw, timing),
    ({ request, workspace, chat }) => {
      const routeContext = routeContextForWorkspace(request, workspace);
      return html(`${factoryWorkbenchChatShellResponse(
        workspace,
        chat,
        routeContext,
      )}${factoryWorkbenchChatShell(
        workspace,
        chat,
        routeContext,
      )}`);
    },
  ));

  app.get(`${basePath}/island/workbench/chat-body`, async (c) => withTiming(
    (timing) => loadWorkbenchRequestChatBodyModel(c.req.raw, timing),
    ({ request, workspace, chat, envelope }) => html(factoryWorkbenchChatBody(
      workspace,
      chat,
      routeContextForWorkspace(request, workspace),
      envelope,
    )),
  ));

  app.get(`${basePath}/island/workbench/select`, async (c) => withTiming(
    (timing) => loadWorkbenchRequestSelectionModel(c.req.raw, timing),
    ({ request, header, workspace, chat, envelope }) => html(factoryWorkbenchSelectionResponse({
      header,
      workspace,
      chat,
      routeContext: routeContextForWorkspace(request, workspace),
      envelope,
    })),
  ));

  app.get(`${basePath}/api/workbench-shell`, async (c) => withTiming(
    (timing) => loadWorkbenchRequestModel(c.req.raw, timing),
    ({ request, model, envelope }) => {
      const snapshot = buildFactoryWorkbenchShellSnapshot(model, request.shellBase, envelope);
      return json(200, shouldRedirectWorkbenchRequest(request, model)
        ? {
            ...snapshot,
            location: buildWorkbenchLink({
              profileId: model.activeProfileId,
              chatId: model.chatId,
              objectiveId: model.objectiveId,
              inspectorTab: model.inspectorTab,
              detailTab: model.detailTab,
              page: model.page,
              focusKind: model.focusKind,
              focusId: model.focusId,
              filter: model.filter,
              basePath: request.shellBase,
            }),
          }
        : snapshot);
    },
  ));

  app.get(basePath, async (c) => withTiming(
    (timing) => loadWorkbenchRequestModel(c.req.raw, timing),
    ({ request, model, envelope }) => {
      if (shouldRedirectWorkbenchRequest(request, model)) {
        return new Response(null, {
          status: 303,
          headers: {
            Location: buildWorkbenchLink({
              profileId: model.activeProfileId,
              chatId: model.chatId,
              objectiveId: model.objectiveId,
              inspectorTab: model.inspectorTab,
              detailTab: model.detailTab,
              page: model.page,
              focusKind: model.focusKind,
              focusId: model.focusId,
              filter: model.filter,
              basePath: request.shellBase,
            }),
            "Cache-Control": "no-store",
          },
        });
      }
      return html(factoryWorkbenchShell(model, request.shellBase, envelope));
    },
  ));

  app.get(`${basePath}/new-chat`, async (c) => wrap(
    async () => buildWorkbenchLink({
      profileId: requestedProfileId(c.req.raw) ?? "generalist",
      chatId: readWorkbenchRequest(c.req.raw).chatId,
      inspectorTab: "chat",
      detailTab: requestedWorkbenchDetailTab(c.req.raw) ?? "queue",
      filter: requestedWorkbenchFilter(c.req.raw),
      basePath: readWorkbenchRequest(c.req.raw).shellBase,
    }),
    (location) => new Response(null, {
      status: 303,
      headers: {
        Location: location,
        "Cache-Control": "no-store",
      },
    }),
  ));
};
