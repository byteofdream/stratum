/**
 * Data-attribute tooltips (`data-tooltip`, optional `data-tooltip-key`).
 * Uses event delegation, so dynamically rendered buttons work automatically.
 */
let tooltip = null;
let showTimer = null;
let hideTimer = null;
let activeTrigger = null;

const SHOW_DELAY = 480;
const HIDE_DELAY = 70;

function targetFor(node) {
  return node instanceof Element ? node.closest('[data-tooltip]') : null;
}

function hideNow() {
  if (showTimer) clearTimeout(showTimer);
  if (hideTimer) clearTimeout(hideTimer);
  showTimer = null;
  hideTimer = null;
  activeTrigger = null;
  if (tooltip) {
    tooltip.classList.remove('is-visible');
    tooltip.setAttribute('aria-hidden', 'true');
  }
}

function position(trigger) {
  const rect = trigger.getBoundingClientRect();
  const tipRect = tooltip.getBoundingClientRect();
  const margin = 8;
  const gap = 8;
  let top = rect.top - tipRect.height - gap;
  if (top < margin) top = rect.bottom + gap;
  let left = rect.left + rect.width / 2 - tipRect.width / 2;
  left = Math.max(margin, Math.min(left, window.innerWidth - tipRect.width - margin));
  tooltip.style.left = `${Math.round(left)}px`;
  tooltip.style.top = `${Math.round(top)}px`;
}

function showFor(trigger) {
  const text = trigger.getAttribute('data-tooltip');
  if (!text || !tooltip) return;
  const key = trigger.getAttribute('data-tooltip-key');
  tooltip.replaceChildren(document.createTextNode(text));
  if (key) {
    const keyNode = document.createElement('span');
    keyNode.className = 'tooltip-key';
    keyNode.textContent = key;
    tooltip.appendChild(keyNode);
  }
  activeTrigger = trigger;
  tooltip.setAttribute('aria-hidden', 'false');
  // Measure first so the tooltip never anchors off-screen.
  tooltip.style.left = '-9999px';
  tooltip.style.top = '-9999px';
  tooltip.classList.add('is-visible');
  position(trigger);
}

function scheduleShow(trigger) {
  if (!trigger || trigger === activeTrigger) return;
  if (hideTimer) clearTimeout(hideTimer);
  if (showTimer) clearTimeout(showTimer);
  hideTimer = null;
  if (tooltip) tooltip.classList.remove('is-visible');
  activeTrigger = trigger;
  showTimer = setTimeout(() => {
    showTimer = null;
    if (activeTrigger === trigger && trigger.isConnected) showFor(trigger);
  }, SHOW_DELAY);
}

function scheduleHide(trigger, related) {
  if (trigger && related instanceof Node && trigger.contains(related)) return;
  if (showTimer) clearTimeout(showTimer);
  showTimer = null;
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    activeTrigger = null;
    if (tooltip) {
      tooltip.classList.remove('is-visible');
      tooltip.setAttribute('aria-hidden', 'true');
    }
  }, HIDE_DELAY);
}

export function initTooltips() {
  tooltip = document.getElementById('tooltip-root');
  if (!tooltip) return;

  document.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'touch') return;
    const trigger = targetFor(event.target);
    if (!trigger) return;
    scheduleShow(trigger);
  });

  document.addEventListener('pointerout', (event) => {
    const trigger = targetFor(event.target);
    if (!trigger) return;
    scheduleHide(trigger, event.relatedTarget);
  });

  document.addEventListener('focusin', (event) => {
    const trigger = targetFor(event.target);
    if (trigger) scheduleShow(trigger);
  });

  document.addEventListener('focusout', (event) => {
    const trigger = targetFor(event.target);
    if (trigger) scheduleHide(trigger, event.relatedTarget);
  });

  document.addEventListener('pointerdown', hideNow, true);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hideNow();
  }, true);
  window.addEventListener('blur', hideNow);
  window.addEventListener('resize', hideNow);
  document.addEventListener('scroll', hideNow, true);
}
