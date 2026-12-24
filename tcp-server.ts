import * as net from "net";
import type { TCPConn } from "./types/tcp.ts";
import type { DynBuf } from "./types/buffer.ts";
import { bufPush, cutTCPMessage } from "./helpers.ts";

function soInit(socket: net.Socket): TCPConn {
    const conn: TCPConn = {
        socket, err: null, ended: false, reader: null,
    }

    socket.on('data',(data: Buffer) => {
        console.assert(conn.reader)
        conn.socket.pause()
        conn.reader!.resolve(data)
        conn.reader = null
    })

    socket.on('end', () =>{
        conn.ended = true

        if (conn.reader){
            conn.reader.resolve(Buffer.from(''))
            conn.reader = null
        }
    })

    socket.on('error', (err: Error) => {
        conn.err = err

        if (conn.reader){
            conn.reader.reject(err)
            conn.reader = null
        }
    })
    return conn
}

function soRead(conn: TCPConn): Promise<Buffer>{
    console.assert(!conn.reader)
    return new Promise((resolve, reject) => {
        if (conn.err){
            reject(conn.err)
            return;
        }

        if (conn.ended){
            resolve(Buffer.from(''))
            return;
        }

        conn.reader = {resolve, reject}
        conn.socket.resume()
    })
}

function soWrite(conn: TCPConn, data: Buffer): Promise<void>{
    console.assert(data.length > 0)
    return new Promise((resolve, reject) =>{
        if (conn.err){
            reject(conn.err)
            return;
        }

        conn.socket.write(data, (err?: Error|null) => {
            if (err){
                reject(err)
            } else {
                resolve()
            }
        })
    })
}

async function serveClient(socket: net.Socket): Promise<void>{
    const conn: TCPConn = soInit(socket);
    const buf: DynBuf = {data: Buffer.alloc(0), length: 0, start: 0};
    
    while (true) {
        const msg: null | Buffer = cutTCPMessage(buf);

        if (!msg) {
            const data: Buffer = await soRead(conn);
            bufPush(buf, data);
            
            if (data.length === 0) {
            console.log('end connection')
            return;
            }

            continue;
        }

        if (msg.equals(Buffer.from('quit\n'))) {
            await soWrite(conn, Buffer.from('bye\n'))
            socket.destroy();
            return;
        } else {
            const reply = Buffer.concat([Buffer.from('Echo: '), msg]);
            await soWrite(conn, reply);
        }

    }
}

async function newConn(socket: net.Socket): Promise<void>{
    console.log('new connection', socket.remoteAddress, socket.remotePort)
    try {
        await serveClient(socket)
    } catch (exc) {
        console.error('exception:', exc)
    } finally {
        socket.destroy()
    }
}

const server = net.createServer({ pauseOnConnect: true });
server.on('error', (err: Error) => { throw err })
server.on('connection', newConn)
server.listen({ host: '127.0.0.1', port: 1234 }, () => {
    console.log('listening on 127.0.0.1:1234')
})