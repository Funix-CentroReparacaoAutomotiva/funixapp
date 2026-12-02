from pathlib import Path
from playwright.sync_api import sync_playwright
import json,datetime
import os
h=Path(os.environ.get('FUNIX_TV01_HTML',str(Path(__file__).resolve().parents[2]/'public'/'tv01.html'))).read_text(encoding='utf-8')
base='2026-12-07'
vs=[dict(experienceId=str(i),model='Veículo '+str(i),plate='ABC'+str(i).zfill(4),present=True,departedAt=None,phase=phase,phaseProjected=False,awaitingStart=False,blocked=(i==2),deliveryDate=due) for i,(phase,due) in enumerate([('finished',base),('bodywork','2026-12-06'),('technical-services','2026-12-09'),('entry-inspection',None),('paint',base),('cleaning','2026-12-12'),('preparation','2026-12-10')])]
vs.append(dict(experienceId='departed',present=False,departedAt='2026-12-07T12:00:00Z',phase='departed'))
vs.append(dict(experienceId='scheduled',present=False,departedAt=None,phase='scheduled'))
plans=[dict(sourceId=str(i),experienceId=e,phase=p,start=start,end=end,priority=1,sourceChanged=changed,actualEnd=actual) for i,(e,p,start,end,changed,actual) in enumerate([('1','bodywork',base,base,False,None),('1','paint',base,base,False,None),('2','technical-services',base,'2026-12-08',False,None),('4','paint',base,base,True,None),('4','bodywork',base,base,False,base),('6','preparation','2026-12-08','2026-12-08',False,None),('6','paint','2026-12-08','2026-12-08',False,None),('6','preparation','2026-12-08','2026-12-08',False,None),('0','paint',base,base,False,None)])]
days=[dict(day=(datetime.date.fromisoformat(base)+datetime.timedelta(days=i)).isoformat(),weekend=i>=5,holiday=False) for i in range(7)]
yard=dict(today=base,vehicles=vs); plan=dict(today=base,plans=plans,days=days)
with sync_playwright() as p:
 b=p.chromium.launch(headless=True,**({'executable_path':os.environ['CHROMIUM_PATH']} if 'CHROMIUM_PATH' in os.environ else {}));
 for w,hh in [(1920,1080),(1280,720)]:
  page=b.new_page(viewport=dict(width=w,height=hh)); errors=[]; page.on('pageerror',lambda e:errors.append(str(e))); req=[]
  page.evaluate("""({yard,plan})=>{window.calls=[];window.fetch=async(path,opts)=>{calls.push((opts.method||'GET')+' '+path);return new Response(JSON.stringify(path.endsWith('/yard')?yard:plan),{status:200,headers:{'Content-Type':'application/json'}})}}""",dict(yard=yard,plan=plan));page.set_content(h);page.wait_for_selector('.vehicle:not(.spare)');req=page.evaluate('calls');
  assert page.locator('.vehicle:not(.spare)').count()==7
  # Datas da semana civil (segunda a domingo), inclusive as já vencidas.
  due_labels={row.locator('.model').inner_text():row.locator('.due').inner_text() for row in page.locator('.vehicle:not(.spare)').all()}
  assert due_labels=={'Veículo 0':'SEG','Veículo 1':'06/12','Veículo 2':'QUA','Veículo 3':'—','Veículo 4':'SEG','Veículo 5':'SÁB','Veículo 6':'QUI'},due_labels
  assert page.evaluate("""() => {const saved=baseDay;try{baseDay='2026-12-09';return [fmt(-3),fmt(-2),fmt(-1),fmt(0),fmt(4),fmt(5),fmt(null)];}finally{baseDay=saved}}""")==['06/12','SEG','TER','QUA','DOM','14/12','—']
  assert page.evaluate("""() => {const saved=baseDay;try{baseDay='2026-12-31';return [fmt(-4),fmt(-3),fmt(0),fmt(1),fmt(3),fmt(4)];}finally{baseDay=saved}}""")==['27/12','SEG','QUI','SEX','DOM','04/01']
  assert page.locator('.kpi-value span:last-child').all_text_contents()==['7','2','1','1','1'],page.locator('.kpi-value span:last-child').all_text_contents()
  assert page.locator('.vehicle .task').count()==6, page.locator('.vehicle .task').count()
  assert page.locator('.vehicle .symbol.inspection').count()==1
  assert page.locator('.vehicle.paused .task.ext').count()==2
  assert page.locator('.vehicle.released .task').count()==0
  assert all(x.startswith('GET ') for x in req)
  assert not errors,errors
  assert page.evaluate('document.documentElement.scrollHeight<=innerHeight && document.documentElement.scrollWidth<=innerWidth')
  print(w,hh,'ok',req)
  page.close()
 # unauthorized never displays real or synthetic data
 page=b.new_page();page.evaluate("window.fetch=async()=>new Response('{}',{status:401})");page.set_content(h);page.wait_for_selector('text=Sessão encerrada.');assert page.locator('.vehicle').count()==0; print('401 ok');page.close()
 # More than 20 vehicles: all KPIs count all records; pages rotate without scrolling.
 page=b.new_page(viewport={'width':1280,'height':720}); many=dict(today=base,vehicles=[dict(vs[1],experienceId=str(i),model=f'Veículo {i}',plate=f'ABC{i:04d}') for i in range(25)]);page.evaluate("""({yard,plan})=>{window.fetch=async(path)=>new Response(JSON.stringify(path.endsWith('/yard')?yard:plan),{status:200})}""",dict(yard=many,plan=dict(today=base,plans=[],days=days)));page.set_content(h);page.wait_for_selector('.vehicle:not(.spare)');assert page.locator('.vehicle:not(.spare)').count()==20;assert page.locator('.kpi-value span:last-child').first.inner_text()=='25';page.evaluate('pageIndex=1;render()');assert page.locator('.vehicle:not(.spare)').count()==5;assert '2/2' in page.locator('.demo').inner_text();print('pagination ok');b.close()
