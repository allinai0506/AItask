import { randomUUID } from 'node:crypto';

// Creation must not recycle a deleted task's identity or overwrite a live task.
// Existing task IDs, including historic numeric IDs, remain valid.
export function newWorkItemId(): string {
  return `WI-${randomUUID()}`;
}
