import { useState, createContext, useContext, useCallback } from "react";
import { formatDuration } from "@/utils/numbers";

/**
 * Context to persist activity-chain expansion state across component
 * transitions (e.g., from PromptReply to HistoricalMessage)
 */
const ThoughtExpansionContext = createContext(null);

export function ThoughtExpansionProvider({ children }) {
  const [expansionStates, setExpansionStates] = useState({});

  const getExpanded = useCallback(
    (messageId) => {
      if (!messageId) return false;
      return expansionStates[messageId] ?? false;
    },
    [expansionStates]
  );

  const setExpanded = useCallback((messageId, expanded) => {
    if (!messageId) return;
    setExpansionStates((prev) => ({
      ...prev,
      [messageId]: expanded,
    }));
  }, []);

  return (
    <ThoughtExpansionContext.Provider value={{ getExpanded, setExpanded }}>
      {children}
    </ThoughtExpansionContext.Provider>
  );
}

export function useThoughtExpansion(messageId) {
  const context = useContext(ThoughtExpansionContext);
  const contextSetExpanded = context?.setExpanded;
  // Stable across renders so consumers can safely memoize on it.
  const setExpanded = useCallback(
    (value) => contextSetExpanded?.(messageId, value),
    [contextSetExpanded, messageId]
  );
  // No provider - fall back to never-expanded local behavior.
  if (!context) return { expanded: false, setExpanded };
  return {
    expanded: context.getExpanded(messageId),
    setExpanded,
  };
}

/**
 * @param {boolean} isThinking
 * @param {number|null} duration - seconds spent working, when it was observed
 * @param {(key: string, params?: Record<string, any>) => string} [t]
 * @returns {string}
 */
export function thoughtLabel(isThinking, duration, t = null) {
  if (isThinking)
    return t ? t("chat_window.thought_in_progress") : "Thinking...";
  if (duration) {
    const formatted = formatDuration(duration);
    return t
      ? t("chat_window.thought_for", { duration: formatted })
      : `Thought for ${formatted}`;
  }
  return t ? t("chat_window.thoughts") : "Thoughts";
}

const THOUGHT_KEYWORDS = ["thought", "thinking", "think", "thought_chain"];
const CLOSING_TAGS = [...THOUGHT_KEYWORDS, "response", "answer"];
export const THOUGHT_REGEX_OPEN = new RegExp(
  THOUGHT_KEYWORDS.map((keyword) => `<${keyword}\\s*(?:[^>]*?)?\\s*>`).join("|")
);
export const THOUGHT_REGEX_CLOSE = new RegExp(
  CLOSING_TAGS.map((keyword) => `</${keyword}\\s*(?:[^>]*?)?>`).join("|")
);
export const THOUGHT_REGEX_COMPLETE = new RegExp(
  THOUGHT_KEYWORDS.map(
    (keyword) =>
      `<${keyword}\\s*(?:[^>]*?)?\\s*>[\\s\\S]*?<\\/${keyword}\\s*(?:[^>]*?)?>`
  ).join("|")
);

/**
 * Removes the wrapping think tags from a thought segment.
 * @param {string} content
 * @returns {string}
 */
export function stripThoughtTags(content = "") {
  return content
    .replace(THOUGHT_REGEX_OPEN, "")
    .replace(THOUGHT_REGEX_CLOSE, "");
}
