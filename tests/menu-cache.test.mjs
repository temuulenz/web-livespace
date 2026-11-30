import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createMenuService} from '../shared/business/menu.mjs';

const owner={id:'owner',role:'owner'};
const deferred=()=>Promise.withResolvers();

function fixture() {
 const cafes=new Map([
  ['a',{id:'a',owner_id:owner.id,status:'active'}],
  ['b',{id:'b',owner_id:'other',status:'active'}]
 ]);
 const item=cafe=>({id:'product',cafe_id:cafe,category_id:'category',name:cafe,base_price:1000,
  discounted_price:900,published:1,archived:0,featured:0,display_order:1,version:1});
 const products=new Map(['a','b'].map(cafe=>[cafe,item(cafe)]));
 const calls={eligibility:0,fills:0};
 let onFill, onPostCommitRead, committed=false;
 const menu=createMenuService({
  fail(status,code,message){throw Object.assign(Error(message),{status,code});},
  id:()=> 'audit',
  sql:{
   async first(query,...args) {
    if(query.includes('FROM cafes')){calls.eligibility++;return cafes.get(args[0]);}
    if(query.includes('FROM menu_categories'))return {id:'category'};
    if(committed&&onPostCommitRead)await onPostCommitRead();
    return structuredClone(products.get(args[0]));
   },
   async all(query,cafe,...args) {
    if(query.includes('FROM menu_items p JOIN')){
     calls.fills++;
     const row=structuredClone(products.get(cafe));
     await onFill?.();
     const offset=args.at(-1);
     return row?.published&&!row.archived&&!offset?[row]:[];
    }
    if(query.includes('FROM menu_item_variants'))return [{id:'variant',product_id:'product',price:1200}];
    return [{id:'category',cafe_id:cafe,published:1}];
   },
   async batch(entries) {
    const [, [,price,,cafe]]=entries;
    const row=products.get(cafe);
    row.base_price=price;
    row.version++;
    committed=true;
   }
  }
 });
 return {menu,cafes,products,calls,holdFill(fn){onFill=fn;},holdPostCommitRead(fn){onPostCommitRead=fn;}};
}

test('menu cache canonicalizes validated queries, retains the response contract, and expires after five seconds',async t=>{
 const {menu,calls,products}=fixture();
 let now=1_000;
 t.mock.method(Date,'now',()=>now);
 const cold=await menu.publicMenu('a',{q:'',offset:'00',limit:'050',ignored:'x'});
 assert.deepEqual(cold,{
  cafe_id:'a',menu_url:'/api/v1/cafes/a/menu',
  categories:[{id:'category',cafe_id:'a',published:1}],
  products:[{...products.get('a'),variants:[{id:'variant',product_id:'product',price:1200}]}],
  pagination:{limit:50,offset:0,has_more:false}
 });
 cold.products[0].base_price=1;
 now+=4_999;
 assert.equal((await menu.publicMenu('a',{limit:'50',offset:'0'})).products[0].base_price,1000);
 assert.deepEqual(calls,{eligibility:2,fills:1});
 for(const query of [{featured:'yes'},{limit:'101'},{offset:'-1'},{q:'x'.repeat(121)}]){
  await assert.rejects(menu.publicMenu('a',query),{code:'validation_failed'});
 }
 assert.equal(calls.fills,1);
 now++;
 await menu.publicMenu('a');
 assert.equal(calls.fills,2);
});

test('menu cache shares identical pending fills and checks publication per request',async()=>{
 const {menu,cafes,calls,holdFill}=fixture();
 const started=deferred(),released=deferred();
 holdFill(()=>{started.resolve();return released.promise;});
 const results=[menu.publicMenu('a',{limit:'50'}),menu.publicMenu('a'),menu.publicMenu('a',{offset:'00'})];
 await started.promise;
 released.resolve();
 const values=await Promise.all(results);
 assert.deepEqual(calls,{eligibility:3,fills:1});
 values[0].products[0].base_price=5;
 assert.equal(values[1].products[0].base_price,1000);
 assert.equal((await menu.publicMenu('b')).products[0].cafe_id,'b');
 cafes.get('a').status='rejected';
 await assert.rejects(menu.publicMenu('a'),{code:'not_found'});
 cafes.delete('a');
 await assert.rejects(menu.publicMenu('a'),{code:'not_found'});
 assert.equal(calls.fills,2);
});

test('menu mutations invalidate immediately after commit and fence old in-flight fills',async()=>{
 const {menu,calls,holdFill,holdPostCommitRead,products}=fixture();
 const oldStarted=deferred(),oldFinish=deferred(),writeRead=deferred(),writeFinish=deferred();
 holdFill(()=>{oldStarted.resolve();return oldFinish.promise;});
 const stale=menu.publicMenu('a');
 await oldStarted.promise;
 holdPostCommitRead(()=>{writeRead.resolve();return writeFinish.promise;});
 const write=menu.update('a','products','product',{base_price:1500,version:1},owner);
 await writeRead.promise;
 holdFill(undefined);
 const fresh=await menu.publicMenu('a');
 assert.equal(fresh.products[0].base_price,1500);
 oldFinish.resolve();
 assert.equal((await stale).products[0].base_price,1000);
 assert.equal((await menu.publicMenu('a')).products[0].base_price,1500);
 assert.equal(calls.fills,2);
 writeFinish.resolve();
 await write;

 // Image-reference paths call this same invalidator after their own commit.
 products.get('a').image_ref='replacement';
 menu.invalidate('a');
 assert.equal((await menu.publicMenu('a')).products[0].image_ref,'replacement');
 assert.equal(calls.fills,3);
 products.get('a').published=0;
 menu.invalidate('a');
 assert.deepEqual((await menu.publicMenu('a')).products,[]);
});

test('menu cache stays bounded and a failed fill can be retried',async()=>{
 const {menu,calls,holdFill}=fixture();
 holdFill(()=>{throw Error('D1 unavailable');});
 await assert.rejects(menu.publicMenu('a'),/D1 unavailable/);
 holdFill(undefined);
 for(let i=0;i<=128;i++)await menu.publicMenu('a',{q:String(i)});
 assert.equal(calls.fills,130);
 await menu.publicMenu('a',{q:'128'});
 assert.equal(calls.fills,130);
 await menu.publicMenu('a',{q:'0'});
 assert.equal(calls.fills,131);
});

test('menu cache tracks at most 128 distinct pending fills',async()=>{
 const {menu,calls,holdFill}=fixture();
 const gate=deferred(),saturated=deferred();
 holdFill(()=>{if(calls.fills===129)saturated.resolve();return gate.promise;});
 const fills=Array.from({length:129},(_,i)=>menu.publicMenu('a',{q:String(i)}));
 await saturated.promise;
 const held=menu.publicMenu('a',{q:'127'}),overflow=menu.publicMenu('a',{q:'128'});
 gate.resolve();
 await Promise.all([...fills,held,overflow]);
 assert.equal(calls.fills,130);
});
