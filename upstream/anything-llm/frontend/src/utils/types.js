export function castToType(key, value) {
  const definitions = {
    openAiTemp: {
      cast: (value) => (value === "" ? null : Number(value)),
    },
    openAiHistory: {
      cast: (value) => Number(value),
    },
    similarityThreshold: {
      cast: (value) => parseFloat(value),
    },
    topN: {
      cast: (value) => Number(value),
    },
    router_id: {
      cast: (value) => (value ? Number(value) : null),
    },
    allowedMcpServers: {
      cast: (value) => {
        try {
          return JSON.parse(value);
        } catch {
          return [];
        }
      },
    },
    allowedModels: {
      cast: (value) => {
        try {
          return JSON.parse(value);
        } catch {
          return [];
        }
      },
    },
  };

  if (!definitions.hasOwnProperty(key)) return value;
  return definitions[key].cast(value);
}
