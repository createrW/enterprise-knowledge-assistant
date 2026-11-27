const swaggerAutogen = require("swagger-autogen")({ openapi: "3.0.0" });
const fs = require("fs");
const path = require("path");

const doc = {
  info: {
    version: "1.0.0",
    title: "AnythingLLM Developer API",
    description:
      "API endpoints that enable programmatic reading, writing, and updating of your AnythingLLM instance. UI supplied by Swagger.io.<br/><br/>" +
      "<b>Permissions in multi-user mode:</b> every API key belongs to a user and requests run with that user's permissions. " +
      "Workspace, chat and thread endpoints only reach workspaces the user is a member of (any other workspace answers <code>404</code>) and threads the user owns. " +
      "Instance management endpoints (admin, documents, system settings, users, embeds, MCP servers and creating, updating or deleting workspaces) require an administrator's key and answer <code>403</code> otherwise. " +
      "Keys that are not bound to an active user, or legacy keys whose owner an administrator has not confirmed yet, answer <code>401</code>. " +
      "In single-user mode any valid key has full access.",
  },
  // Swagger-autogen does not allow us to use relative paths as these will resolve to
  // http:///api in the openapi.json file, so we need to monkey-patch this post-generation.
  host: "/api",
  schemes: ["http"],
  securityDefinitions: {
    BearerAuth: {
      type: "http",
      scheme: "bearer",
      bearerFormat: "JWT",
    },
  },
  security: [{ BearerAuth: [] }],
  definitions: {
    InvalidAPIKey: {
      message: "Invalid API Key",
    },
    UnboundAPIKey: {
      error: "This API key is not associated with a user.",
    },
    AdminRequired: {
      error: "This endpoint requires an administrator API key.",
    },
    NotFound: {
      error: "Workspace my-workspace not found.",
    },
  },
};

const outputFile = path.resolve(__dirname, "./openapi.json");
const endpointsFiles = [
  "../endpoints/api/auth/index.js",
  "../endpoints/api/admin/index.js",
  "../endpoints/api/document/index.js",
  "../endpoints/api/workspace/index.js",
  "../endpoints/api/workspace/documents.js",
  "../endpoints/api/workspace/models.js",
  "../endpoints/api/system/index.js",
  "../endpoints/api/workspaceThread/index.js",
  "../endpoints/api/userManagement/index.js",
  "../endpoints/api/openai/index.js",
  "../endpoints/api/embed/index.js",
  "../endpoints/api/mcpServers/index.js",
];

swaggerAutogen(outputFile, endpointsFiles, doc).then(({ data }) => {
  // Remove Authorization parameters from arguments.
  for (const path of Object.keys(data.paths)) {
    if (data.paths[path].hasOwnProperty("get")) {
      let parameters = data.paths[path].get?.parameters || [];
      parameters = parameters.filter((arg) => arg.name !== "Authorization");
      data.paths[path].get.parameters = parameters;
    }

    if (data.paths[path].hasOwnProperty("post")) {
      let parameters = data.paths[path].post?.parameters || [];
      parameters = parameters.filter((arg) => arg.name !== "Authorization");
      data.paths[path].post.parameters = parameters;
    }

    if (data.paths[path].hasOwnProperty("delete")) {
      let parameters = data.paths[path].delete?.parameters || [];
      parameters = parameters.filter((arg) => arg.name !== "Authorization");
      data.paths[path].delete.parameters = parameters;
    }
  }

  // Every key-protected endpoint (documented with a 403) can also answer 401 in
  // multi-user mode when the key is not bound to an active user.
  for (const operations of Object.values(data.paths)) {
    for (const operation of Object.values(operations)) {
      if (!operation?.responses?.["403"] || operation.responses["401"])
        continue;
      operation.responses["401"] = {
        description:
          "The API key is not associated with an active user (multi-user mode).",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/UnboundAPIKey" },
          },
        },
      };
    }
  }

  const openApiSpec = {
    ...data,
    servers: [
      {
        url: "/api",
      },
    ],
  };
  fs.writeFileSync(outputFile, JSON.stringify(openApiSpec, null, 2), {
    encoding: "utf-8",
    flag: "w",
  });
  console.log(`Swagger-autogen:  \x1b[32mPatched servers.url ✔\x1b[0m`);
});
