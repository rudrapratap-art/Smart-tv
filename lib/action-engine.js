class ActionEngine {
  constructor({ authorize = () => false } = {}) {
    this.authorize = authorize;
    this.actions = new Map();
  }

  register(name, definition) {
    if (!name || typeof definition?.handler !== "function") {
      throw new TypeError("An action name and handler are required.");
    }
    if (this.actions.has(name)) throw new Error("Action already registered: " + name);
    this.actions.set(name, {
      requiresAdmin: Boolean(definition.requiresAdmin),
      handler: definition.handler,
      verify: typeof definition.verify === "function" ? definition.verify : null
    });
    return this;
  }

  async execute(name, context = {}) {
    const action = this.actions.get(name);
    if (!action) return { ok: false, code: "UNKNOWN_ACTION", message: "Unknown action: " + name };
    if (action.requiresAdmin && !this.authorize(context.senderId)) {
      return { ok: false, code: "FORBIDDEN", message: "This action requires an authorized admin." };
    }

    try {
      const data = await action.handler(context);
      if (action.verify && !(await action.verify(data, context))) {
        return { ok: false, code: "VERIFICATION_FAILED", message: "Action result could not be verified." };
      }
      return { ok: true, verified: Boolean(action.verify), data };
    } catch (error) {
      return {
        ok: false,
        code: "EXECUTION_FAILED",
        message: error?.message || "Action execution failed."
      };
    }
  }

  list() {
    return [...this.actions.keys()];
  }
}

function createActionEngine(options) {
  return new ActionEngine(options);
}

module.exports = { ActionEngine, createActionEngine };
