import { suggestUniqueUsernames } from "./auth.js";
import { escapeHtml } from "./ui.js";

export function attachUsernameSuggestions(input, container) {
  let timer = null;
  let requestId = 0;

  input.addEventListener("input", () => {
    const currentRequest = ++requestId;
    window.clearTimeout(timer);
    const rawName = input.value.trim().replace(/\/\d{3,5}$/, "");
    if (!rawName) {
      container.replaceChildren();
      return;
    }

    container.innerHTML = '<span class="bill-meta">Finding available usernames…</span>';
    timer = window.setTimeout(async () => {
      try {
        const suggestions = await suggestUniqueUsernames(rawName);
        if (currentRequest !== requestId) return;
        if (suggestions.length === 0) {
          container.innerHTML = '<span class="auth-error">Use a name up to 26 characters, then choose a suggested suffix.</span>';
          return;
        }

        container.innerHTML = `
          <span class="username-suggestion-label">Choose a unique username:</span>
          <div class="username-suggestion-list">
            ${suggestions.map((username) => `
              <button type="button" class="username-suggestion" data-username-suggestion="${escapeHtml(username)}">
                ${escapeHtml(username)}
              </button>
            `).join("")}
          </div>
        `;
      } catch (error) {
        if (currentRequest !== requestId) return;
        container.innerHTML = `<span class="auth-error">${escapeHtml(error?.message || "Could not load username suggestions.")}</span>`;
      }
    }, 250);
  });

  container.addEventListener("click", (event) => {
    const button = event.target.closest("[data-username-suggestion]");
    if (!button) return;
    requestId += 1;
    window.clearTimeout(timer);
    input.value = button.dataset.usernameSuggestion;
    container.innerHTML = `<span class="username-selected">Selected <strong>${escapeHtml(input.value)}</strong></span>`;
  });
}
