/**
 * Repo identity helpers shared by retrospective scoring and the
 * example-report tooling.
 *
 * A repo's name can change: it can be renamed or transferred. GitHub's
 * numeric repository ID (`databaseId`) cannot. Anything that asks "has a model
 * seen this repo?" must key on the ID, or a renamed training repo looks new.
 */
import { createHash } from 'node:crypto';

/** Repo names compare case-insensitively, as GitHub resolves them. */
export const repoKey = (repo: string): string => repo.trim().toLowerCase();

/** Hash of a repo name for a private exclusion list: sha256(salt ‖ 0x00 ‖ lowercased owner/name), hex. */
export function hashRepo(salt: string, repo: string): string {
  return createHash('sha256')
    .update(salt)
    .update('\0')
    .update(repoKey(repo))
    .digest('hex');
}

/** A GitHub repository ID: a positive integer. */
export const isRepoDatabaseId = (id: unknown): id is number =>
  typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

/**
 * Hash of a repo's stable GitHub ID: sha256(salt ‖ 0x00 ‖ "github-repo-id:" ‖ id), hex.
 * The prefix keeps an ID hash from ever equalling a name hash under the same salt.
 */
export function hashRepoId(salt: string, databaseId: number): string {
  if (!isRepoDatabaseId(databaseId))
    throw new TypeError('hashRepoId: not a repository ID');
  return createHash('sha256')
    .update(salt)
    .update('\0')
    .update(`github-repo-id:${databaseId}`)
    .digest('hex');
}
