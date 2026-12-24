import type { TCPConn } from "./types/tcp.ts";
import { soWrite } from "./socket.ts";

export type BufferedWriter = {
    write: (data: Buffer) => Promise<void>;
    flush: () => Promise<void>;
}

export function createBufferedWriter(conn: TCPConn, capacity: number = 64 * 1024): BufferedWriter {
    const buf = Buffer.alloc(capacity);
    let used = 0;

    const flush = async (): Promise<void> => {
        if (used === 0) return;
        const out = buf.subarray(0, used);
        used = 0;
        await soWrite(conn, out);
    }

    const write = async (data: Buffer): Promise<void> => {
        if (data.length === 0) return;

        if (used + data.length > capacity) {
            await flush();
        }

        if (data.length >= capacity) {
            await soWrite(conn, data);
            return;
        }

        data.copy(buf, used);
        used += data.length;
    }

    return { write, flush };
}
