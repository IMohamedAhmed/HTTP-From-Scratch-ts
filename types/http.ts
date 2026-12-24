export type HTTPReq = {
    method: string;
    uri: Buffer;
    version: string;
    headers: Buffer[];
}

export type HTTPRes = {
    code: number;
    headers: Buffer[];
    body: BodyReader;
}

export type BodyReader = {
    length: number;
    read: () => Promise<Buffer>;
}