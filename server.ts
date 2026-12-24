import * as net from "net";
import type { DynBuf } from "./types/buffer.ts";
import type { BodyReader, HTTPReq, HTTPRes } from "./types/http.ts";
import type { TCPConn } from "./types/tcp.ts";
import { HTTPError } from "./errors.ts";
import { soInit, soRead } from "./socket.ts";
import { bufPush, cutMessage, handleReq, readerFromMemory, readerFromReq, writeHTTPRes } from "./helpers.ts";

async function serveClient(conn: TCPConn): Promise<void>{
    const buf: DynBuf = {data: Buffer.alloc(0), length: 0, start: 0}

    while (true) {
        const msg: null | HTTPReq = cutMessage(buf);

        if (!msg) {
            const data = await soRead(conn);
            bufPush(buf, data);
            
            if (data.length === 0 && buf.length === 0) {
                return;
            }

            if (data.length === 0) {
                throw new HTTPError(400, "Bad Request");
            }

            continue;
        }

        const reqBody: BodyReader = readerFromReq(conn, buf, msg);
        const res: HTTPRes = await handleReq(msg, reqBody);
        await writeHTTPRes(conn, res);

        if (msg.version === '1.0') {
            return;
        }

        while ((await reqBody.read()).length > 0) {}
    }
}

async function newConn(socket: net.Socket): Promise<void> {
    const conn: TCPConn = soInit(socket);
    try {
        await serveClient(conn);
    } catch (exc) {
        console.error('exception:', exc);
        if (exc instanceof HTTPError) {
            const res: HTTPRes = {
                code: exc.code,
                headers: [],
                body: readerFromMemory(Buffer.from(exc.message + '\n'))
            }
            try {
                await writeHTTPRes(conn, res);
            } catch (exc2) {}

        }
    } finally {
        socket.destroy();
    }
}

const server = net.createServer({ pauseOnConnect: true });
server.on('error', (err: Error) => { throw err });
server.on('connection', newConn);
server.listen({ host: '127.0.0.1', port: 1234 }, () => {
    console.log('listening on http://127.0.0.1:1234');
});
