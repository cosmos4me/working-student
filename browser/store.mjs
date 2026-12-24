export class BrowserStore{
  static async open(){
    const request=indexedDB.open('working-student',1);request.onupgradeneeded=()=>{for(const name of ['templates','jobs','files'])request.result.createObjectStore(name);};
    const db=await new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});return new BrowserStore(db);
  }
  constructor(db){this.db=db;}
  async all(name){return this.read(name,store=>store.getAll());}
  async get(name,key){return this.read(name,store=>store.get(key));}
  async read(name,callback){const req=callback(this.db.transaction(name).objectStore(name));return new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
  async write(operations){return new Promise((resolve,reject)=>{const tx=this.db.transaction([...new Set(operations.map(o=>o.store))],'readwrite');for(const o of operations){const store=tx.objectStore(o.store);if(o.remove)store.delete(o.key);else store.put(o.value,o.key);}tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(tx.error??Error('브라우저 저장 공간을 확인하세요.'));});}
}
export class MemoryStore{
  constructor(){this.data=new Map(['templates','jobs','files'].map(k=>[k,new Map()]));}
  async all(name){return [...this.data.get(name).values()];}
  async get(name,key){return this.data.get(name).get(key);}
  async write(ops){for(const o of ops){if(o.remove)this.data.get(o.store).delete(o.key);else this.data.get(o.store).set(o.key,o.value);}}
}
