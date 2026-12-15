/*
 * BPT local harness only. Bifrost supplies the `bifrost` module when it builds
 * or serves this app; a plain checkout cannot resolve it, so `vitest run` and
 * `vite build` fail before any test runs. This stub lets the local configs in
 * this folder resolve the import. Tests still replace it with vi.mock("bifrost").
 * Runtime shapes mirror src/bifrost.d.ts; nothing here talks to a server.
 */
import type { ReactNode } from "react";

const unavailable = (name: string) => () => {
  throw new Error(`bifrost.${name} is not available outside a Bifrost instance (local stub).`);
};

export class TableAccessDeniedError extends Error {}
export class TableNotFoundError extends Error {}
export class FileAccessDeniedError extends Error {}
export class FileNotFoundError extends Error {}
export class FilePolicyError extends Error {}

export const BifrostHeader = () => null;
export const BifrostProvider = ({ children }: { children?: ReactNode }) => <>{children}</>;
export const tables = new Proxy({}, { get: (_target, key) => unavailable(`tables.${String(key)}`) });
export const files = new Proxy({}, { get: (_target, key) => unavailable(`files.${String(key)}`) });
export const useBifrostContext = unavailable("useBifrostContext");
export const useTable = unavailable("useTable");
export const useInfiniteTable = unavailable("useInfiniteTable");
export const useFiles = unavailable("useFiles");
export const useWorkflow = unavailable("useWorkflow");
export const useWorkflowMutation = unavailable("useWorkflowMutation");
export const useWorkflowQuery = unavailable("useWorkflowQuery");
