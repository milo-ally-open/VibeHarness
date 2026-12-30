const nameSchema = {
  safeParse(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return { success: false, error: new Error("Expected an object argument.") };
    }
    const name = value.name;
    if (typeof name !== "string" || name.trim().length === 0 || name.length > 80) {
      return { success: false, error: new Error("name must be a non-empty string of at most 80 characters.") };
    }
    return { success: true, data: { name: name.trim() } };
  },
};

export default function activate(api) {
  api.registerTool({
    id: "desktop-tool-starter.greet",
    definition: {
      name: "starter_greet_person",
      description: "Create a short greeting for a named person.",
      inputSchema: nameSchema,
      inputJsonSchema: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 80, description: "Person to greet." },
        },
        required: ["name"],
        additionalProperties: false,
      },
      readOnly: true,
    },
    async execute({ name }) {
      return { content: `Hello, ${name}!` };
    },
  });

  api.registerCommand({
    name: "starter-greet",
    description: "Ask the Agent to use the starter greeting tool.",
    run(name) {
      const normalizedName = name.trim();
      return normalizedName
        ? `Call starter_greet_person with name ${normalizedName}.`
        : "Ask who should be greeted, then call starter_greet_person with that name.";
    },
  });

  api.logger.info("Desktop Tool Starter activated.");
  return () => api.logger.info("Desktop Tool Starter deactivated.");
}
