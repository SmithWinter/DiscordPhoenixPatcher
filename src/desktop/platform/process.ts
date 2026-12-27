import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

export async function runProcess(command: string, args: string[]) {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => {
        stdout += chunk;
    });
    child.stderr.on("data", chunk => {
        stderr += chunk;
    });
    const code = await new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", code => resolve(code ?? -1));
    });
    if (code !== 0) {
        throw new Error(`${command} exited with code ${code}: ${stderr.trim() || stdout.trim()}`);
    }
    return { stdout, stderr };
}

async function windowsProcessTreeAlive(rootPid: number) {
    const { stdout } = await runProcess("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'
    ]);
    const parents = new Map<number, number>();
    for (const line of stdout.split(/\r?\n/)) {
        const [pid, parent] = line.trim().split(/\s+/).map(Number);
        if (Number.isSafeInteger(pid) && Number.isSafeInteger(parent)) {
            parents.set(pid, parent);
        }
    }
    const active = new Set<number>([rootPid]);
    for (const pid of parents.keys()) {
        let current = pid;
        const visited = new Set<number>();
        while (!visited.has(current)) {
            if (active.has(current)) {
                return true;
            }
            visited.add(current);
            if (!parents.has(current)) {
                break;
            }
            current = parents.get(current)!;
        }
    }
    return false;
}

export async function waitForProcessTree(pid: number) {
    if (process.platform === "win32") {
        while (await windowsProcessTreeAlive(pid)) {
            await delay(250);
        }
        return;
    }
    while (true) {
        try {
            process.kill(-pid, 0);
            await delay(250);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ESRCH") {
                return;
            }
            throw error;
        }
    }
}
