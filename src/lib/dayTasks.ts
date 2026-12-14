// Read and change one day's checklist inside a weekly planner page (VisionDoc HTML).
// A week page has an `<h3 data-day="YYYY-MM-DD">` heading per day; the tasks under a
// heading are `<li class="doc-task" data-checked="true|false">` items inside
// `<ul class="doc-tasks">` (the same markup the planner editor and scripts/coach.mjs use).
//
// A task has three states: open, done (data-checked="true") and skipped
// (data-skipped="true", data-checked="false"): consciously not doing it today, so it
// isn't counted as missed.

export type TaskState = 'open' | 'done' | 'skipped';

export interface DayTask {
  /** Position among this day's tasks (stable until the list changes). */
  index: number;
  text: string;
  state: TaskState;
}

const parse = (html: string): HTMLTemplateElement => {
  const t = document.createElement('template');
  t.innerHTML = html || '';
  return t;
};

/** The top-level nodes between `dayISO`'s heading and the next day heading. */
function sectionNodes(root: DocumentFragment, dayISO: string): { head: Element | null; nodes: Element[] } {
  const kids = Array.from(root.children);
  const i = kids.findIndex((el) => el.tagName === 'H3' && el.getAttribute('data-day') === dayISO);
  if (i < 0) return { head: null, nodes: [] };
  const nodes: Element[] = [];
  for (let j = i + 1; j < kids.length; j++) {
    if (kids[j].tagName === 'H3' && kids[j].hasAttribute('data-day')) break;
    nodes.push(kids[j]);
  }
  return { head: kids[i], nodes };
}

function taskItems(nodes: Element[]): HTMLLIElement[] {
  const out: HTMLLIElement[] = [];
  for (const n of nodes) {
    const lists = n.matches('ul.doc-tasks') ? [n] : Array.from(n.querySelectorAll('ul.doc-tasks'));
    for (const ul of lists) ul.querySelectorAll(':scope > li').forEach((li) => out.push(li as HTMLLIElement));
  }
  return out;
}

const stateOf = (li: Element): TaskState =>
  li.getAttribute('data-checked') === 'true' ? 'done' : li.getAttribute('data-skipped') === 'true' ? 'skipped' : 'open';

const textOf = (li: Element) => (li.textContent || '').replace(/\s+/g, ' ').trim();

/** Does the page have a heading for this day? */
export function hasDay(html: string, dayISO: string): boolean {
  return !!sectionNodes(parse(html).content, dayISO).head;
}

export function readDayTasks(html: string, dayISO: string): DayTask[] {
  const { nodes } = sectionNodes(parse(html).content, dayISO);
  return taskItems(nodes)
    .map((li, index) => ({ index, text: textOf(li), state: stateOf(li) }))
    .filter((t) => t.text);
}

/** Set one task's state. Returns the new HTML, or null if the task wasn't found
 * (the list changed underneath; caller should refetch). `expectText` guards that. */
export function setTaskState(html: string, dayISO: string, index: number, expectText: string, state: TaskState): string | null {
  const t = parse(html);
  const li = taskItems(sectionNodes(t.content, dayISO).nodes)[index];
  if (!li || textOf(li) !== expectText) return null;
  li.classList.add('doc-task');
  li.setAttribute('data-checked', state === 'done' ? 'true' : 'false');
  if (state === 'skipped') li.setAttribute('data-skipped', 'true');
  else li.removeAttribute('data-skipped');
  return t.innerHTML;
}

/** Append a task to the day's checklist (grows its last list, or starts one). */
export function addDayTask(html: string, dayISO: string, text: string): string | null {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  const t = parse(html);
  const { head, nodes } = sectionNodes(t.content, dayISO);
  if (!head) return null;
  const li = document.createElement('li');
  li.className = 'doc-task';
  li.setAttribute('data-checked', 'false');
  li.textContent = clean;
  const lists = taskItems(nodes).length ? nodes.flatMap((n) => (n.matches('ul.doc-tasks') ? [n] : Array.from(n.querySelectorAll('ul.doc-tasks')))) : [];
  const last = lists[lists.length - 1];
  if (last) {
    last.appendChild(li);
  } else {
    const ul = document.createElement('ul');
    ul.className = 'doc-tasks';
    ul.appendChild(li);
    // Replace a lone empty line under the heading, otherwise add after the section.
    const blank = nodes.length === 1 && nodes[0].tagName === 'P' && !textOf(nodes[0]) ? nodes[0] : null;
    if (blank) blank.replaceWith(ul);
    else (nodes[nodes.length - 1] || head).after(ul);
  }
  return t.innerHTML;
}
