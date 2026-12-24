import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {isIP} from 'node:net';

const failure=(message,status)=>Object.assign(new Error(message),{status});
const digest=value=>createHash('sha256').update(String(value??'')).digest();
const equal=(a,b)=>timingSafeEqual(digest(a),digest(b));
const cookie=(req,key)=>String(req.headers.cookie??'').split(';').map(x=>x.trim()).find(x=>x.startsWith(key+'='))?.slice(key.length+1);
export function deploymentConfig(env=process.env){
  const deployed=env.ENERGY_DEPLOYED==='1';const port=Number(env.PORT??env.ENERGY_APP_PORT??8765);
  if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Server port must be 1024..65535');
  if(deployed){
    if(String(env.ENERGY_ACCESS_PASSWORD??'').length<16||String(env.ENERGY_ACCESS_PASSWORD).length>256)throw Error('ENERGY_ACCESS_PASSWORD must contain 16..256 characters');
    if(String(env.ENERGY_ORIGIN_SECRET??'').length<32)throw Error('ENERGY_ORIGIN_SECRET must contain at least 32 characters');
    if(!env.ENERGY_APP_DATA)throw Error('ENERGY_APP_DATA must point to the persistent data directory');
  }
  return {deployed,port,bind:deployed?'0.0.0.0':'127.0.0.1',origin:`http://127.0.0.1:${port}`,password:env.ENERGY_ACCESS_PASSWORD,originSecret:env.ENERGY_ORIGIN_SECRET};
}
export function accessControl(config,{now=Date.now}={}){
  const sessions=new Map(),attempts=new Map(),ttl=12*3600000;
  function request(req){
    let origin=config.origin;
    if(config.deployed){
      if(!equal(req.headers['x-origin-secret'],config.originSecret))throw failure('페이지를 찾을 수 없습니다.',404);
      const host=String(req.headers['x-working-student-host']??'');
      if(!/^[a-zA-Z0-9.-]+(?::\d+)?$/.test(host)||req.headers['x-working-student-proto']!=='https')throw failure('프록시 주소를 확인하세요.',403);
      origin='https://'+host.toLowerCase();
    }else if(![`127.0.0.1:${config.port}`,`localhost:${config.port}`].includes(req.headers.host))throw failure('로컬 주소로만 접속할 수 있습니다.',403);
    if(req.headers.origin&&req.headers.origin!==origin)throw failure('다른 웹사이트에서 보낸 요청은 허용하지 않습니다.',403);
    return origin;
  }
  function loggedIn(req){
    if(!config.deployed)return true;
    const id=cookie(req,'working-student-auth'),until=sessions.get(id);
    if(!until||until<=now()){sessions.delete(id);return false;}return true;
  }
  function login(req,password){
    if(!config.deployed)throw failure('로컬 실행에는 로그인이 필요하지 않습니다.',409);
    const ip=isIP(String(req.headers['x-real-ip']??''))?req.headers['x-real-ip']:req.socket?.remoteAddress??'unknown';
    const previous=attempts.get(ip);const record=previous&&previous.until>now()?previous:{count:0,until:now()+15*60000};
    if(record.count>=5)throw failure('로그인 시도가 많습니다. 15분 후 다시 시도하세요.',429);
    if(typeof password!=='string'||password.length>256||!equal(password,config.password)){
      record.count++;if(attempts.size>=1000)attempts.delete(attempts.keys().next().value);attempts.set(ip,record);throw failure('비밀번호를 확인하세요.',401);
    }
    attempts.delete(ip);for(const [id,until] of sessions)if(until<=now())sessions.delete(id);
    if(sessions.size>=1000)sessions.delete(sessions.keys().next().value);
    const id=randomBytes(32).toString('hex');sessions.set(id,now()+ttl);
    return `working-student-auth=${id}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${ttl/1000}`;
  }
  function logout(req){sessions.delete(cookie(req,'working-student-auth'));return 'working-student-auth=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0';}
  return {request,loggedIn,login,logout};
}
