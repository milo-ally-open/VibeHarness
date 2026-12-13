import type {
  BeforeToolCallHook,
  BeforeToolCallHookRegistry,
  ToolRegistrationOwner,
} from "@vibeharness/tool";

type HookRegistration = {
  readonly hook: BeforeToolCallHook;
  readonly owner?: ToolRegistrationOwner;
  active: boolean;
};

export function createBeforeToolCallHookRegistry(): BeforeToolCallHookRegistry {
  const registrations: HookRegistration[] = [];

  return {
    register(hook, owner) {
      const registration: HookRegistration = {
        hook,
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
        .map((entry) => entry.hook);
    },
  };
}
