import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createRequire} from 'node:module'
import {mkdirSync} from 'node:fs'
const cwd=resolve('muse-empty')
mkdirSync(cwd,{recursive:true})
const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:cwd,TMP:cwd,HOME:cwd,USERPROFILE:cwd,LOCALAPPDATA:cwd,APPDATA:cwd,CI:'1'}
const req=createRequire(resolve('spikes/package.json'))
const sdk=await import(pathToFileURL(req.resolve('@muse-code/sdk')))
const h=sdk.spawnMspConnection({command:resolve('muse.exe'),args:['serve'],cwd,env})
try{
  const host=await h.initialize({clientInfo:{name:'agentmeet',title:'AgentMeet',version:'0.1'}})
  console.log('MSP initialized',!!host.initializeResult,host.initializeResult.sessionDurability)
  const client=new sdk.MuseClient(host.connection,{durability:sdk.readSessionDurability(host.initializeResult),host})
  const session=await client.startSession({workspaceRoot:cwd})
  console.log('Muse session',!!session)
} catch(e){console.log(e.name,e.message.slice(0,220));process.exitCode=1}
finally {await h.close()}
