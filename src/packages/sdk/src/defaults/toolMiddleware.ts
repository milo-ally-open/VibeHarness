import type {
  ToolExecutionMiddleware,
  ToolExecutionMiddlewareRegistry,
  ToolRegistrationOwner,
} from "@vibeharness/tool";

type MiddlewareRegistration = {
  readonly middleware: ToolExecutionMiddleware;
  readonly owner?: ToolRegistrationOwner;
  active: boolean;
};

export function createToolExecutionMiddlewareRegistry(): ToolExecutionMiddlewareRegistry {
  const registrations: MiddlewareRegistration[] = [];

  return {
    register(middleware, owner) {
      const registration: MiddlewareRegistration = {
        middleware,
        ...(owner === undefined ? {} : { owner }),
        active: true,
      };
      registrations.push(registration);

      return {
        dispose() {
          registration.active = false;
          const index = registrations.indexOf(registration);
          if (index >= 0) registrations.splice(index, 1);
        },
      };
    },
    list() {
      return registrations
        .filter((entry) => entry.active && (entry.owner?.isActive() ?? true))
        .map((entry) => entry.middleware);
    },
  };
}
