import type { DynBuf } from "./types/buffer.js";
import { constants } from "./constants.js";
import type { BodyReader, HTTPReq, HTTPRes } from "./types/http.ts";
import type { TCPConn } from "./types/tcp.ts";
import { HTTPError } from "./errors.ts";
import { soRead } from "./socket.ts";
import { createBufferedWriter } from "./writer.ts";

export const cutMessage = (buf: DynBuf): null | HTTPReq => {
    const idx = buf.data.subarray(buf.start, buf.start + buf.length).indexOf('\r\n\r\n');
    if (idx < 0) {
        if (buf.length >= constants.kMaxHeaderLen) {
            throw new HTTPError(413, "Header too long");
        }
        return null
    }
    const msg = parseHTTPReq(buf.data.subarray(buf.start, buf.start + idx + 4));
    bufPop(buf, idx + 4);
    return msg
}

const parseHTTPReq = (data: Buffer): HTTPReq => {
    const lines: Buffer[] = splitLines(data);
    
    if (!lines) throw new HTTPError(400, 'bad request') 
    
    if (!lines[0]) throw new HTTPError(400, "bad request");
    const [method, uri, version] = parseRequestLine(lines[0]);
    const headers: Buffer[] = []

    for (let i = 1; i < lines.length - 1; i++) {
        const h = Buffer.from(lines[i]!)
        if (!validateHeader(h)) {
            throw new HTTPError(400, 'bad field')
        }
        headers.push(h)
    }
    console.assert(lines[lines.length - 1]!.length === 0)
    return {
        method, uri, version, headers,
    }
}

const splitLines = (data: Buffer): Buffer[] => {
    const lines: Buffer[] = [];
    let start = 0;

    while (true) {
        const end = data.indexOf('\r\n', start);
        if (end < 0) break;
        lines.push(data.subarray(start, end));
        start = end + 2;
    }

    return lines;
}

const parseRequestLine = (line: Buffer): [string, Buffer, string] => {
    const parts = line.toString('latin1').split(' ');
    if (parts.length !== 3) {
        throw new HTTPError(400, 'bad request line');
    }
    const [method, uri, version] = parts as [string, string, string];

    if (method.length === 0 || ![...Buffer.from(method, 'latin1')].every(isTchar)) {
        throw new HTTPError(400, 'bad method');
    }

    if (uri.length === 0) {
        throw new HTTPError(400, 'bad URI');
    }

    const match = /^HTTP\/(\d)\.(\d)$/.exec(version);
    if (!match) {
        throw new HTTPError(400, 'bad HTTP version');
    }
    if (match[1] !== '1') {
        throw new HTTPError(505, 'HTTP version not supported');
    }

    return [method, Buffer.from(uri, 'latin1'), `${match[1]}.${match[2]}`];
}

const validateHeader = (h: Buffer): boolean => {
    const colon = h.indexOf(':');
    if (colon <= 0) {
        return false;
    }

    for (let i = 0; i < colon; i++) {
        if (!isTchar(h[i]!)) return false;
    }

    for (let i = colon + 1; i < h.length; i++) {
        const c = h[i]!;
        const ok =
            c === 0x20 ||
            c === 0x09 ||
            (c >= 0x21 && c <= 0x7e) ||
            c >= 0x80;
        if (!ok) return false;
    }

    return true;
}

const isTchar = (c: number): boolean => {
    return (c >= 0x30 && c <= 0x39) ||
        (c >= 0x41 && c <= 0x5a) ||
        (c >= 0x61 && c <= 0x7a) ||
        "!#$%&'*+-.^_`|~".includes(String.fromCharCode(c));
}

const fieldGet = (headers: Buffer[], key: string): null | Buffer => {
    for (const h of headers) {
        const colon = h.indexOf(':'); 
        const name = h.subarray(0, colon).toString('latin1');
        if (name.toLowerCase() !== key.toLowerCase()) continue;

        let start = colon + 1;
        let end = h.length;
        while (start < end && (h[start] === 0x20 || h[start] === 0x09)) start++;
        while (end > start && (h[end - 1] === 0x20 || h[end - 1] === 0x09)) end--;

        return h.subarray(start, end);
    }

    return null;
}

const parseDec = (text: string): number => {
    if (!/^\d+$/.test(text)) return NaN;
    const n = Number(text);
    return Number.isSafeInteger(n) ? n : NaN;
}

const statusText: Record<number, string> = {
    200: 'OK',
    400: 'Bad Request',
    404: 'Not Found',
    413: 'Content Too Large',
    500: 'Internal Server Error',
    501: 'Not Implemented',
    505: 'HTTP Version Not Supported',
}

const encodeHTTPResp = (resp: HTTPRes): Buffer => {
    const lines: string[] = [
        `HTTP/1.1 ${resp.code} ${statusText[resp.code] ?? 'Unknown'}`,
        ...resp.headers.map((h) => h.toString('latin1')),
        '',
        '',
    ];
    return Buffer.from(lines.join('\r\n'), 'latin1');
}

export const readerFromReq = (conn: TCPConn, buf: DynBuf, req: HTTPReq): BodyReader => {
    let bodyLen = -1;
    const contentLen = fieldGet(req.headers, 'Content-Length');
    
    if (contentLen) {
        bodyLen = parseDec(contentLen.toString('latin1'))
        
        if (isNaN(bodyLen)) throw new HTTPError(400, 'bad Content-Length.');
    }

    const bodyAllowed = !(req.method === 'GET' || req.method === 'HEAD');
    const chunked = fieldGet(req.headers, 'Transfer-Encoding')?.equals(Buffer.from('chunked')) || false

    if (!bodyAllowed && (bodyLen > 0 || chunked)) throw new HTTPError(400, 'HTTP body not allowed.');
    
    if (!bodyAllowed) bodyLen = 0;

    if(bodyLen >= 0) {
        return readerFromConnLength(conn, buf, bodyLen)
    } else if (chunked) {
        throw new HTTPError(501, 'TODO')
    } else {
        throw new HTTPError(501, 'TODO')
    }


}

const readerFromConnLength = (conn: TCPConn, buf: DynBuf, remain: number): BodyReader => {
    return {
        length: remain,
        read: async (): Promise<Buffer> => {
            if (remain === 0) {
                return Buffer.from('');
            }
            if (buf.length === 0) {
                const data = await soRead(conn);
                bufPush(buf, data);

                if (data.length === 0) throw new Error('Unexpected EOF from HTTP body');
            }
            
            const consume = Math.min(buf.length, remain);
            remain -= consume;
            const data = Buffer.from(buf.data.subarray(buf.start, buf.start + consume))
            bufPop(buf, consume)
            return data
        }
    }
}

export const handleReq = async (req: HTTPReq, body: BodyReader): Promise<HTTPRes> => {
    let res: BodyReader;
    
    switch (req.uri.toString("latin1")) {
        case '/echo':
            res = body;
            break;
        default:
            res = readerFromMemory(Buffer.from('hello world.\n'))
            break;
       }

    return {
        code: 200,
        headers: [Buffer.from('Server: my_first_http_server')],
        body: res
    }
}

export const readerFromMemory = (data: Buffer): BodyReader => {
    let done = false;

    return {
        length: data.length,
        read: async (): Promise<Buffer> => {
            if (done) {
                return Buffer.from('')
            } else {
                done = true
                return data
            }
        }
    }
}

export const writeHTTPRes = async (conn: TCPConn, res: HTTPRes): Promise<void> => {
    if (res.body.length < 0) {
        throw new Error('TODO: chunked encoding');
    }
    console.assert(!fieldGet(res.headers, 'Content-Length'));
    res.headers.push(Buffer.from(`Content-Length: ${res.body.length}`));
    const w = createBufferedWriter(conn);
    await w.write(encodeHTTPResp(res));
    while (true) {
        const data = await res.body.read();
        if (data.length === 0) {
            break;
        }
        await w.write(data);
    }
    await w.flush();
}

export const bufPush =  ( buf: DynBuf, data: Buffer): void => {
        const newLen = buf.length + data.length;

        if (buf.data.length < newLen + buf.start) {
            let cap = Math.max(buf.data.length * 2, 32);

            while (cap < newLen) {
                cap *= 2;
            }

            const grown = Buffer.alloc(cap);
            buf.data.copy(grown, 0, buf.start, buf.start + buf.length);
            buf.data = grown;
            buf.start = 0;
        }

        data.copy(buf.data, buf.start + buf.length, 0);
        buf.length = newLen;
}   

export const cutTCPMessage = (buf: DynBuf): null | Buffer => {
    const idx = buf.data.subarray(buf.start, buf.start + buf.length).indexOf('\n');

    if (idx < 0) {
        return null
    }

    const msg = Buffer.from(buf.data.subarray(buf.start, buf.start + buf.length).subarray(0, idx + 1));
    bufPop(buf, idx + 1); 
    return msg
}

const bufPop = (buf: DynBuf, length: number): void => {
    buf.start += length;
    buf.length -= length;

    if (buf.length === 0) {
        buf.start = 0;
        return;
    }
    
    if (buf.start >= buf.data.length / 2) {
        buf.data.copyWithin(0, buf.start, buf.start + buf.length);
        buf.start = 0;
    }
}