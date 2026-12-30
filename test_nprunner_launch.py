"""Exercise the actual launch adapter source without importing production Dashboard."""
import ast
import base64
import hashlib
import hmac
import json
from pathlib import Path
import subprocess
import tempfile
import time
from types import SimpleNamespace
import unittest
from urllib.parse import parse_qsl,urlencode

HERE=Path(__file__).resolve().parent
class LaunchTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup);p=Path(temp.name)
        users=p/"users.json";users.write_text(json.dumps({"202":{"name":"synthetic"}}))
        vk=p/"vk.txt";vk.write_text("synthetic-vk-secret")
        self.token="synthetic-tg-token"
        tree=ast.parse((HERE/"dashboard.py").read_text())
        names={"_gate_uid_ok","_auth_time_valid","_verify_vk_sign","_verify_init_data","_runner_verified_launch"}
        module=ast.Module(body=[node for node in tree.body if isinstance(node,ast.FunctionDef) and node.name in names],type_ignores=[])
        self.env={"Path":Path,"_ADMIN_USER_ID":101,"_USERS_JSON_PATH":str(users),"_USERS_ISOLATION_READY":True,
                  "_AUTH_MAX_AGE":86400,"_AUTH_FUTURE_SKEW":300,"_VK_APP_ID":555,"_VK_ADMIN_ID":777,
                  "_VK_SECRET_PATH":str(vk),"time":time,"hmac":hmac,"hashlib":hashlib,"_json":json,"parse_qsl":parse_qsl,
                  "_bot_token":lambda:self.token}
        exec(compile(module,str(HERE/"dashboard.py"),"exec"),self.env)
        self.verify=self.env["_runner_verified_launch"]
    def tg(self,uid,age=0):
        p={"user":json.dumps({"id":uid}),"auth_date":str(int(time.time())-age)}
        key=hmac.new(b"WebAppData",self.token.encode(),hashlib.sha256).digest()
        p["hash"]=hmac.new(key,"\n".join(f"{k}={p[k]}" for k in sorted(p)).encode(),hashlib.sha256).hexdigest()
        return urlencode(p)
    def vk(self,uid):
        p={"vk_app_id":"555","vk_user_id":str(uid),"vk_ts":str(int(time.time()))}
        sig=hmac.new(b"synthetic-vk-secret",urlencode(sorted(p.items())).encode(),hashlib.sha256).digest()
        p["sign"]=base64.urlsafe_b64encode(sig).decode().rstrip("=")
        return urlencode(p)
    @staticmethod
    def req(uid=None,headers=None,android=False,query=None):
        return SimpleNamespace(state=SimpleNamespace(uid=uid,android_full=android),headers=headers or {},query_params=query or {})
    def test_registered_signed_tg_identity_and_no_fallback(self):
        guest=self.tg(202)
        self.assertEqual(self.verify(self.req(202,{"X-Telegram-Init-Data":guest})),202)
        self.assertIsNone(self.verify(self.req(101,{"X-Telegram-Init-Data":guest})))
        self.assertIsNone(self.verify(self.req(303,{"X-Telegram-Init-Data":self.tg(303)})))
        self.assertIsNone(self.verify(self.req(101,query={"tgauth":self.tg(101)})))
        self.assertIsNone(self.verify(self.req(101,{"X-Telegram-Init-Data":"user=101"})))
        self.assertIsNone(self.verify(self.req(101,{"X-Telegram-Init-Data":self.tg(101,90000)})))
        self.assertIsNone(self.verify(self.req(None)))
    def test_real_vk_signature_and_verified_android_state(self):
        self.assertEqual(self.verify(self.req(101,{"X-VK-Params":self.vk(777)})),101)
        self.assertIsNone(self.verify(self.req(101,{"X-VK-Params":self.vk(888)})))
        self.assertIsNone(self.verify(self.req(202,{"X-VK-Params":self.vk(777)})))
        self.assertEqual(self.verify(self.req(101,android=True)),101)
        self.assertIsNone(self.verify(self.req(None,android=True)))
    def test_miniapp_post_then_same_origin_without_url_credentials(self):
        html=(HERE/"miniapp.html").read_text()
        start=html.index("let runnerLaunchInFlight = false;")
        stop=html.index("// Common copy and note formatting helpers",start)
        script=html[start:stop]
        node="""
const assert=require('node:assert/strict');
let calls=[],nav=[],alerts=[],ok=true,stored=[];
global.fetch=async (url,options)=>{calls.push({url,options});return {ok};};
global.sessionStorage={setItem:(k,v)=>stored.push([k,v])};
global.window={location:{assign:u=>nav.push(u)},NPMiniappNext:{recordTabVisit:()=>{}},
  Telegram:{WebApp:{openLink:()=>{throw new Error('external browser forbidden')}}}};
global.alert=m=>alerts.push(m);
"""+script+"""
(async()=>{
await openGame();assert.equal(calls[0].url,'/api/nprunner/v2/session');
assert.equal(calls[0].options.method,'POST');assert.equal(calls[0].options.credentials,'same-origin');
assert.deepEqual(nav,['/']);assert.deepEqual(stored,[['nprunner_from_miniapp','1']]);
ok=false;await openGame();assert.deepEqual(nav,['/']);assert.equal(alerts.length,1);
})().catch(e=>{console.error(e);process.exit(1)});
"""
        subprocess.run(["node","-e",node],check=True,capture_output=True)

if __name__=="__main__":unittest.main()
