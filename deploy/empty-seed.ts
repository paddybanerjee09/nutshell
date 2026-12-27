// Replacement for the omitted local data module. Shared modules still import its interface.
export const fixtureRepositories: Array<{ id: number; installationId: number; name: string; description: string }> = [];
export const fixtureGrants: Array<{ userId: string; repositoryId: number; canRead: boolean; canWrite: boolean; canConfigure: boolean }> = [];
export const personas = new Proxy({} as Record<"coordinator" | "reader" | "other", { id: string; name: string; email: string }>, {
  get() { throw new Error("Local accounts are unavailable in this release."); },
});
