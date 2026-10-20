const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const source = fs.readFileSync(
  'miniapp_shared_images.js', 'utf8'
);

const tick = async () => {
  for(let i=0;i<30;i++)
    await new Promise(resolve=>setImmediate(resolve));
};

function fixture() {
  const dom = new JSDOM(
    '<div id="shared-list"></div>',
    {url:'https://test.local',runScripts:'outside-only'}
  );

  const w=dom.window;
  const calls=[];
  const viewers=[];
  const revoked=[];
  const pending=[];

  w.toast=message=>{throw Error(message);};
  w.confirm=()=>true;
  w.URL.createObjectURL=()=> 'blob:photo-'+calls.length;
  w.URL.revokeObjectURL=url=>revoked.push(url);

  w._shOpen=1;
  w._shLoadList=async()=>{};

  w.openAttachLightbox=(...args)=>{
    viewers.push(args);
    const ov=w.document.createElement('div');
    ov.id='attach-lightbox';
    w.document.body.append(ov);
  };

  w._shRenderList=(box)=>{
    box.innerHTML=
      '<div class="sh-task-entry">'+
      '<div class="shop-item" data-sh-image-item="7"></div>'+
      '</div>';
  };

  w.fetch=(url)=>{
    calls.push(url);
    if(url.endsWith('/images')){
      return Promise.resolve(new Response(JSON.stringify({
        ok:true,
        items:{7:[
          {id:'photo1',name:'Первое.png'},
          {id:'photo2',name:'Второе.png'}
        ]}
      })));
    }

    if(url.includes('?thumb=true')){
      return Promise.resolve(new Response('thumb'));
    }

    return new Promise(resolve=>{
      pending.push(()=>resolve(new Response('full')));
    });
  };

  w.eval(source);

  return {
    w,dom,calls,viewers,revoked,pending,
    box:w.document.getElementById('shared-list')
  };
}

test('полноразмерное фото открывается после обновления списка',async()=>{
  const f=fixture();
  try{
    f.w._shRenderList(f.box,{id:1,kind:'todo'});
    await tick();

    const preview=f.box.querySelector('.sh-image-preview');
    assert.ok(preview);
    preview.click();

    await tick();

    // НП: Имитация обновления списка во время загрузки фото.
    f.box.innerHTML='';

    assert.equal(f.pending.length,2);
    f.pending.forEach(resolve=>resolve());
    await tick();

    assert.equal(f.viewers.length,1);
    assert.equal(f.viewers[0][2].length,2);
    assert.equal(f.viewers[0][3],0);
    assert.equal(
      f.w.document.querySelector('#attach-lightbox')!==null,
      true
    );

    assert.ok(f.calls.some(url=>
      url.endsWith('/images/photo1')
    ));
    assert.ok(f.calls.some(url=>
      url.endsWith('/images/photo2')
    ));

    f.w.document.getElementById('attach-lightbox').remove();
    await tick();

    assert.equal(f.revoked.length,2);
  }finally{
    f.dom.window.close();
  }
});

test('вторую фотографию можно открыть первой',async()=>{
  const f=fixture();
  try{
    f.w._shRenderList(f.box,{id:1,kind:'todo'});
    await tick();

    const previews=f.box.querySelectorAll('.sh-image-preview');
    assert.equal(previews.length,2);

    previews[1].click();
    await tick();

    f.pending.forEach(resolve=>resolve());
    await tick();

    assert.equal(f.viewers.length,1);
    assert.equal(f.viewers[0][1],'Второе.png');
    assert.equal(f.viewers[0][3],1);
  }finally{
    f.dom.window.close();
  }
});
