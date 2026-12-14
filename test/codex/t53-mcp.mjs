import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const folder=fs.mkdtempSync(path.join(os.tmpdir(),"codex-beautify-mcp-"));
const client=new Client({name:"codex-beautify-test",version:"1"});
const root=path.resolve("release/codex");
const spec=JSON.parse(fs.readFileSync(path.join(root,".mcp.json"),"utf8")).mcpServers["codex-beautify"];
const transport=new StdioClientTransport({
  command:process.execPath,
  args:spec.args.map(arg=>arg.replace("${CODEX_PLUGIN_ROOT}",root)),
  env:{...process.env,...spec.env,CODEX_BEAUTIFY_DATA_DIR:folder},
});
try {
  await client.connect(transport);
  assert.equal(client.getServerVersion().name,"codex-beautify");
  const {tools}=await client.listTools();
  const names=tools.map(tool=>tool.name);
  for (const name of ["apply_options","set_background","import_scene_wallpaper","beautify_status","reset_appearance"]) assert.ok(names.includes(name));
  assert.ok(!names.includes("repair_launchers"));
  const schema=tools.find(tool=>tool.name==="apply_options").inputSchema.properties;
  assert.ok(schema.bubble && !schema.chat_session_hover && !schema.spinner);
  const result=await client.callTool({name:"beautify_status",arguments:{}});
  assert.deepEqual(JSON.parse(result.content[0].text),{});
  console.log("T53 passed: MCP handshake, "+tools.length+" tools, Codex schema and empty isolated config");
} finally {
  await client.close();
  fs.rmSync(folder,{recursive:true,force:true});
}
