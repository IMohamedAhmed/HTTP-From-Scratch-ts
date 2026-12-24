# HTTP-From-Scratch-ts

An HTTP/1.1 server built from scratch in TypeScript on top of raw TCP sockets, without Node's `http` module, Express, or any other framework.

Every layer is written by hand: turning socket events into `async`/`await`, buffering the byte stream, parsing requests according to the RFCs, streaming bodies, and writing responses.

## Table of Contents

- [Why](#why)
- [Features](#features)
- [Getting Started](#getting-started)
- [Usage](#usage)
- [How It Works](#how-it-works)
- [Project Structure](#project-structure)
- [Design Decisions](#design-decisions)
- [Limitations](#limitations)
- [Roadmap](#roadmap)
- [Acknowledgements](#acknowledgements)
- [License](#license)

## Why

Frameworks hide how the web works. Building a server from raw TCP up shows what is really going on underneath: TCP is a byte stream rather than a series of messages, the end of a message has to be found by the parser, and small details in the HTTP spec decide whether a server is correct or exploitable.

## Features

- **Raw TCP**: built on Node's `net` module only.
- **Promise-based socket API**: `soRead` / `soWrite` turn Node's event-based sockets into code you can `await`.
- **Backpressure**: sockets are paused until the server is ready to read, so data never piles up.
- **Dynamic buffer**: collects bytes until a full message has arrived. It grows by doubling and removes data from the front cheaply, without O(n²) copying.
- **Strict HTTP/1.1 request parsing**, following RFC 9110 and RFC 9112:
  - request line: method, URI, and `HTTP/1.x` version
  - header names and values validated character by character
  - case-insensitive header lookup
  - digit-only `Content-Length`
- **Streaming request and response bodies**: bodies are read and written piece by piece, so large payloads never have to fit in memory.
- **Keep-alive**: many requests on one connection.
- **Pipelining**: several requests sent at once are answered correctly and in order.
- **Buffered writer**: small writes are batched, so a small response goes out in a single write.
- **Error responses**: `400`, `413`, `501` and `505`, with a message for the client.

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) 20 or newer (developed on Node 24)
- npm

### Installation

```bash
git clone https://github.com/IMohamedAhmed/HTTP-From-Scratch-ts.git
cd HTTP-From-Scratch-ts
npm install
```

### Running

| Command | What it does |
|---|---|
| `npm run dev` | Runs the server from the TypeScript source and restarts on save |
| `npm run build` | Type-checks and compiles to JavaScript in `dist/` |
| `npm start` | Runs the compiled server from `dist/` |

The server listens on `http://127.0.0.1:1234`.

## Usage

```bash
# a simple GET
curl http://127.0.0.1:1234/
# → hello world.

# /echo sends the request body back
curl -d 'hi there' http://127.0.0.1:1234/echo
# → hi there

# see the full response, including headers
curl -i http://127.0.0.1:1234/
```

### Routes

| Route | Response |
|---|---|
| `/echo` | The request body, streamed back |
| anything else | `hello world.` |

### Trying pipelining

Send two requests in one go, without waiting for the first response:

```bash
printf 'POST /echo HTTP/1.1\r\nContent-Length: 3\r\n\r\nabcGET / HTTP/1.1\r\n\r\n' | nc 127.0.0.1 1234
```

Both responses come back in order.

### Trying error handling

```bash
# invalid header name → 400 Bad Request
printf 'GET / HTTP/1.1\r\nBad Name: x\r\n\r\n' | nc 127.0.0.1 1234

# unsupported version → 505 HTTP Version Not Supported
printf 'GET / HTTP/2.0\r\n\r\n' | nc 127.0.0.1 1234
```

## How It Works

The server is built in four layers. Each layer only uses the one below it.

```
┌──────────────────────────────────────────────────────┐
│ 4. App      handleReq                                 │  decides what to answer
├──────────────────────────────────────────────────────┤
│ 3. HTTP     cutMessage, parseHTTPReq, readerFromReq,  │  bytes ⇄ requests / responses
│             writeHTTPRes                              │
├──────────────────────────────────────────────────────┤
│ 2. Buffer   bufPush, bufPop, createBufferedWriter     │  collects and batches bytes
├──────────────────────────────────────────────────────┤
│ 1. Socket   soInit, soRead, soWrite                   │  Node events → async/await
└──────────────────────────────────────────────────────┘
```

### The life of a request

1. A client connects, and `newConn` wraps the socket with `soInit`.
2. `serveClient` reads bytes with `soRead` and appends them to a dynamic buffer.
3. `cutMessage` looks for `\r\n\r\n`, the end of the header. Until it is found, the server keeps reading.
4. `parseHTTPReq` turns the header into a request object (method, URI, version, headers), rejecting anything the RFCs don't allow.
5. `readerFromReq` uses `Content-Length` to create a reader for exactly that many body bytes.
6. `handleReq` picks the response.
7. `writeHTTPRes` sends the status line and headers, then streams the body, through a buffered writer.
8. The loop starts again for the next request on the same connection, until the client disconnects.

## Project Structure

```
.
├── server.ts          # entry point: connection loop and server startup
├── helpers.ts         # HTTP parsing, body readers, response writing, dynamic buffer
├── socket.ts          # promise-based socket API: soInit, soRead, soWrite
├── writer.ts          # buffered writer: batches small writes
├── errors.ts          # HTTPError: an error carrying an HTTP status code
├── constants.ts       # limits, such as the maximum header size
├── tcp-server.ts      # the earlier TCP echo server, kept for reference
└── types/
    ├── tcp.ts         # TCPConn
    ├── buffer.ts      # DynBuf
    └── http.ts        # HTTPReq, HTTPRes, BodyReader
```

## Design Decisions

**TCP is a stream, not messages.** One `data` event may hold half a request or several requests. The parser never assumes one read is one message, which is what makes pipelining work.

**Strict parsing.** Ambiguous input, such as a `GET` with a body or a `Content-Length` like `5abc`, is rejected with `400` instead of guessed at. Lenient parsers that disagree with each other are the root cause of HTTP request smuggling.

**No CR or LF in header values.** Allowing them would let an attacker end the header early and control the body (response splitting).

**Amortized buffer operations.** Removing data from the front of the buffer only moves a `start` offset. The data is moved back to the front only when half the buffer is wasted, which keeps processing linear even with many small pipelined messages.

**Streaming bodies.** A body is a `BodyReader` with a `read()` method rather than a single `Buffer`, so `/echo` can pass a large upload straight through without holding it in memory.

**Buffered writes.** Each socket write has a fixed cost. `createBufferedWriter` collects small writes and flushes them together.

## Limitations

This is a learning project and isn't meant for production. Not implemented yet:

- Chunked transfer encoding (`Transfer-Encoding: chunked`), for requests and responses
- Bodies without a length (read until the connection closes)
- `HEAD` responses without a body
- Timeouts for slow or idle clients
- HTTPS

## Roadmap

- [x] Promise-based TCP sockets
- [x] Dynamic buffer
- [x] HTTP/1.1 request parsing
- [x] `Content-Length` bodies
- [x] Keep-alive and pipelining
- [x] Buffered writer
- [ ] Chunked transfer encoding
- [ ] Serving static files
- [ ] Range requests
- [ ] Caching (`ETag`, `Last-Modified`, `304 Not Modified`)
- [ ] Compression
- [ ] WebSockets

## Acknowledgements

- [Build Your Own Web Server From Scratch In JavaScript](https://build-your-own.org/webserver/), the book this project follows
- [codecrafters-io/build-your-own-x](https://github.com/codecrafters-io/build-your-own-x)
- [RFC 9110: HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110.html)
- [RFC 9112: HTTP/1.1](https://www.rfc-editor.org/rfc/rfc9112.html)

## License

ISC
