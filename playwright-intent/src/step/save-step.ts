import type { TestScope } from "../fixture/test-scope";
import { invalidateStep } from "../loader/step-loader";
import { materializeStep } from "../store/local-files";
import type { Step } from "./step-path";
import { renderStepFile } from "./step-file";

export async function saveStep(
	scope: TestScope,
	{ key, kind, intent }: Step & { key: string },
	code: string,
): Promise<string> {
	const source = renderStepFile({ kind, intent, test: scope.testTitle, code });
	await scope.store.put(key, source);
	const file = scope.localPath(key);
	await materializeStep(file, source);
	invalidateStep(file);
	return source;
}
