import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { parseEnv } from "node:util";
import type { FileChange } from "./file-change";

/** The environment, with `.env` beside the config filling in what's unset. */
export async function readEnv(
	directory: string,
): Promise<Record<string, string | undefined>> {
	const env = await fs
		.readFile(path.join(directory, ".env"), "utf8")
		.catch(() => "");
	const set = Object.entries(process.env).filter(([, value]) => value);
	return { ...parseEnv(env), ...Object.fromEntries(set) };
}

export interface IgnoreCheck {
	/** Adds `.env` to `.gitignore`, when Git wouldn't ignore it yet. */
	change?: FileChange;
	/** Whether Git ignores `.intent`, where steps are saved. */
	intentIgnored: boolean;
}

export async function checkIgnores(directory: string): Promise<IgnoreCheck> {
	const file = path.join(directory, ".gitignore");
	const before = await fs.readFile(file, "utf8").catch(() => null);
	const envIgnored = gitIgnores(directory, ".env");
	const intentIgnored = gitIgnores(directory, ".intent/step.ts") === true;
	const needsEntry =
		envIgnored === false ||
		(envIgnored === undefined &&
			before !== null &&
			!/^\/?(?:\*\*\/)?\.env\*?$/m.test(before));
	if (!needsEntry) return { intentIgnored };
	return {
		intentIgnored,
		change: {
			file,
			before,
			after: before ? `${before.trimEnd()}\n.env\n` : ".env\n",
			summary: "ignores .env",
		},
	};
}

/** Whether Git ignores the path, or undefined outside a repository. */
function gitIgnores(directory: string, file: string): boolean | undefined {
	const result = spawnSync("git", ["check-ignore", "-q", file], {
		cwd: directory,
	});
	if (result.status === 0) return true;
	if (result.status === 1) return false;
	return undefined;
}
