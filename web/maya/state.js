// Project Maya dialog adapter retained under the MIT license in LICENSE.maya-mit.
import {useState} from "./preact.js";

let dialogNode = null;
export function openDialog({title, node, wide = false}) {
  dialogNode = node;
  renderDialog(title, wide);
}
export function closeDialog() {
  dialogNode?.remove();
  dialogNode = null;
}
function renderDialog(title, wide) {
  closeDialog();
  const backdrop = document.createElement("div");
  backdrop.className = `dialog-backdrop${wide ? " dialog-backdrop--wide" : ""}`;
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-label", title);
  const panel = document.createElement("div");
  panel.className = "dialog";
  const heading = document.createElement("h2");
  heading.textContent = title;
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Close";
  close.addEventListener("click", closeDialog);
  panel.append(heading, close, dialogNode);
  backdrop.append(panel);
  backdrop.addEventListener("click", (event) => { if (event.target === backdrop) closeDialog(); });
  document.body.append(backdrop);
  dialogNode = backdrop;
  close.focus();
}
// This adapter does not use Preact state; openDialog is synchronous in the
// Markdown renderer. The import keeps the original component dependency explicit.
void useState;
