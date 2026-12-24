import * as net from "net";
import { bufPush, cutMessage } from "./helpers.js";
function soInit(socket) {
    const conn = {
        socket, err: null, ended: false, reader: null,
    };
    socket.on('data', (data) => {
        console.assert(conn.reader);
        conn.socket.pause();
        conn.reader.resolve(data);
        conn.reader = null;
    });
    socket.on('end', () => {
        conn.ended = true;
        if (conn.reader) {
            conn.reader.resolve(Buffer.from('EOF'));
            conn.reader = null;
        }
    });
    socket.on('error', (err) => {
        conn.err = err;
        if (conn.reader) {
            conn.reader.reject(err);
            conn.reader = null;
        }
    });
    return conn;
}
function soRead(conn) {
    console.assert(!conn.reader);
    return new Promise((resolve, reject) => {
        if (conn.err) {
            reject(conn.err);
            return;
        }
        if (conn.ended) {
            resolve(Buffer.from('EOF'));
            return;
        }
        conn.reader = { resolve, reject };
        conn.socket.resume();
    });
}
function soWrite(conn, data) {
    console.assert(data.length > 0);
    return new Promise((resolve, reject) => {
        if (conn.err) {
            reject(conn.err);
            return;
        }
        conn.socket.write(data, (err) => {
            if (err) {
                reject(err);
            }
            else {
                resolve();
            }
        });
    });
}
async function serveClient(socket) {
    const conn = soInit(socket);
    const buf = { data: Buffer.alloc(0), length: 0 };
    while (true) {
        const msg = cutMessage(buf);
        if (!msg) {
            const data = await soRead(conn);
            bufPush(buf, data);
            if (data.length === 0) {
                console.log('end connection');
                return;
            }
            continue;
        }
        if (msg.equals(Buffer.from('quit\n'))) {
            await soWrite(conn, Buffer.from('bye\n'));
            socket.destroy();
            return;
        }
        else {
            const reply = Buffer.concat([Buffer.from('Echo: '), msg]);
            await soWrite(conn, reply);
        }
    }
}
async function newConn(socket) {
    console.log('new connection', socket.remoteAddress, socket.remotePort);
    try {
        await serveClient(socket);
    }
    catch (exc) {
        console.error('exception:', exc);
    }
    finally {
        socket.destroy();
    }
}
//# sourceMappingURL=server.js.map