import { LIMITS } from './limits.js';

export function htmlProblem(html) {
  if (typeof html !== 'string') return 'html must be a self-contained document';
  if (html.length < 20) return 'html must be a self-contained document';
  if (html.length > LIMITS.html) return 'html is too large';
  if (html.includes('\u0000')) return 'html is not valid text';
  if (!/<(?:!doctype|html|body|div|main|button|canvas|script|h1|p)\b/i.test(html)) {
    return 'html must be an HTML document';
  }
  return '';
}

export function cleanTitle(raw) {
  let title = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f]/g, '').trim() : '';
  if (!title) title = 'Untitled game';
  return title.slice(0, LIMITS.title);
}

export function cleanError(raw) {
  return String(raw ?? '').replace(/[\u0000-\u001f]/g, '').slice(0, 300) || 'bot reported a failure';
}
