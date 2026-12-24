import * as net from "net";
import type { TCPConn } from "./types/tcp.ts";

export function soInit(socket: net.Socket): TCPConn {
    const conn: TCPConn = {
        socket, err: null, ended: false, reader: null,
    }

    socket.on('data', (data: Buffer) => {
        console.assert(conn.reader !== null)
        conn.socket.pause()
        conn.reader!.resolve(data)
        conn.reader = null
    })

    socket.on('end', () => {
        conn.ended = true

        if (conn.reader) {
            conn.reader.resolve(Buffer.from(''))
            conn.reader = null
        }
    })

    socket.on('error', (err: Error) => {
        conn.err = err

        if (conn.reader) {
            conn.reader.reject(err)
            conn.reader = null
        }
    })

    return conn
}

export function soRead(conn: TCPConn): Promise<Buffer> {
    console.assert(!conn.reader)
    return new Promise((resolve, reject) => {
        if (conn.err) {
            reject(conn.err)
            return;
        }

        if (conn.ended) {
            resolve(Buffer.from(''))
            return;
        }

        conn.reader = { resolve, reject }
        conn.socket.resume()
    })
}

export function soWrite(conn: TCPConn, data: Buffer): Promise<void> {
    console.assert(data.length > 0)
    return new Promise((resolve, reject) => {
        if (conn.err) {
            reject(conn.err)
            return;
        }

        conn.socket.write(data, (err?: Error | null) => {
            if (err) {
                reject(err)
            } else {
                resolve()
            }
        })
    })
}
