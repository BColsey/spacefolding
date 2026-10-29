import { afterEach, describe, expect, it } from 'vitest';
import { request, type Server } from 'node:http';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { startSSEServer } from '../src/mcp/server.js';
import { startWebServer } from '../src/web/server.js';
import type { PipelineOrchestrator } from '../src/pipeline/orchestrator.js';
const servers: Server[]=[];
const pipeline={getAllChunks:()=>[{id:'sample',text:'local context'}]} as unknown as PipelineOrchestrator;
afterEach(async()=>{for(const server of servers.splice(0)){server.closeAllConnections(); await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}});
function get(server:Server,path:string,headers:Record<string,string>={}) {
  const address=server.address(); if(!address || typeof address==='string') throw new Error('No address');
  return new Promise<{status:number;body:string}>((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:address.port,path,headers},res=>{
      let body=''; res.on('data',chunk=>{
        body+=chunk;
        if(res.headers['content-type']==='text/event-stream'){resolve({status:res.statusCode!,body});res.destroy();}
      });res.on('end',()=>resolve({status:res.statusCode!,body}));
    });req.on('error',reject);req.end();
  });
}
describe('local HTTP boundaries',()=>{
  it('binds SSE to loopback and rejects hostile Host and Origin before session creation',async()=>{
    const server=await startSSEServer(pipeline,{port:0}); servers.push(server);
    expect((server.address() as {address:string}).address).toBe('127.0.0.1');
    expect((await get(server,'/sse',{host:'attacker.invalid'})).status).toBe(403);
    expect((await get(server,'/sse',{origin:'https://attacker.invalid'})).status).toBe(403);
    expect((await get(server,'/sse',{'sec-fetch-site':'cross-site'})).status).toBe(403);
    expect((await get(server,'/sse')).status).toBe(200);
  });
  it('protects the web inspector with the same Host and Origin checks',async()=>{
    const server=startWebServer({port:0,pipeline});servers.push(server);await once(server,'listening');
    expect((await get(server,'/api/chunks',{host:'attacker.invalid'})).status).toBe(403);
    expect((await get(server,'/api/chunks',{origin:'null'})).status).toBe(403);
    const result=await get(server,'/api/chunks'); expect(result.status).toBe(200);expect(result.body).toContain('local context');
  });
  it('requires authentication before remote binding and checks bearer tokens',async()=>{
    await expect(startSSEServer(pipeline,{port:0,host:'0.0.0.0'})).rejects.toThrow(/token|auth/i);
    const server=await startSSEServer(pipeline,{port:0,host:'0.0.0.0',token:'fixture-only-token'}); servers.push(server);
    expect((await get(server,'/sse')).status).toBe(401);
    expect((await get(server,'/sse',{authorization:'Bearer wrong'})).status).toBe(401);
    expect((await get(server,'/sse',{authorization:'Bearer fixture-only-token'})).status).toBe(200);
  });
  it('supports an actual local MCP client handshake', async () => {
    const server = await startSSEServer(pipeline, { port: 0 }); servers.push(server);
    const port = (server.address() as { port: number }).port;
    const client = new Client({name:'security-regression', version:'1.0.0'});
    try {
      await client.connect(new SSEClientTransport(new URL(`http://127.0.0.1:${port}/sse`)));
      expect((await client.listTools()).tools).toHaveLength(4);
    } finally { await client.close(); }
  });
  it('challenges browser clients and accepts Basic credentials for the inspector', async () => {
    const server = startWebServer({port:0, pipeline, token:'fixture-only-token'});
    servers.push(server); await once(server, 'listening');
    expect((await get(server, '/api/chunks')).status).toBe(401);
    const credentials = Buffer.from('spacefolding:fixture-only-token').toString('base64');
    expect((await get(server, '/api/chunks', {authorization:`Basic ${credentials}`})).status).toBe(200);
  });
  it('rejects occupied SSE ports rather than silently falling back to stdio',async()=>{
    const server=await startSSEServer(pipeline,{port:0});servers.push(server);
    await expect(startSSEServer(pipeline,{port:(server.address() as {port:number}).port})).rejects.toMatchObject({code:'EADDRINUSE'});
  });
});
