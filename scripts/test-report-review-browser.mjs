// Progress-report review panel (PO 2026-12-12): Approval Queue cards open a panel with the report, its attachment previewed inline, the client,
// protection, released proposal and earlier reports; Approve / Reject live only there. Run against the isolated QA server on 5190 started with
// RMC2_DATA_DIR=test-results/report-review/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on (fixtures are imported by staff). [TEST] records only.
// Browser: RMC2_BROWSER_EXECUTABLE (Brave / Chromium).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { chromium } from 'playwright-core';
import { navigate } from './revamp-navigation.mjs';
const base=process.env.RMC2_TEST_URL||'http://127.0.0.1:5190',out='test-results/report-review';await mkdir(out,{recursive:true});
if(!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base))throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
const executablePath=process.env.RMC2_BROWSER_EXECUTABLE||['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
const checks=[],errors=[];const pass=name=>{checks.push(name);process.stdout.write('PASS '+name+'\n');};
const browser=await chromium.launch({executablePath,headless:true});
async function ctxFor(email,viewport={width:1440,height:950}){const ctx=await browser.newContext({viewport});ctx.setDefaultTimeout(60000);assert.ok((await ctx.request.post(base+'/api/operations/login',{data:{email,password:'Rmc2Local!2026'}})).ok());return ctx;}
try{
  const staff=await ctxFor('cryssa@rmc2.local'),head=await ctxFor('emerson@rmc2.local'),soa=await ctxFor('soa@rmc2.local');
  const post=async(ctx,route,data,status=200)=>{const res=await ctx.request.post(base+'/api/operations/'+route,data instanceof Object&&data.multipart?data:{data});assert.equal(res.status(),status,route+' '+await res.text());return await res.json();};
  const sample=await (await staff.request.get(base+'/api/operations/sample-form')).body();
  async function releasedClient(label){
    const book=new ExcelJS.Workbook();await book.xlsx.load(sample);const company='[TEST] Review '+label+' '+randomUUID().slice(0,6);for(const c of ['B10','D14','B21'])book.worksheets[0].getCell(c).value=company;
    let r=(await post(staff,'intake',{multipart:{file:{name:'f.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(await book.xlsx.writeBuffer())},sender:label+'.agent@example.com',ownerId:'soa'}},201)).inquiry;
    await post(staff,'inquiries/'+r.id+'/activity',{tab:randomUUID(),action:'start'});
    r=(await post(staff,'inquiries/'+r.id+'/save',{revision:r.revision,fields:{...r.fields,employeeAges:'25–58',dependents:'0',payment:'Annual'},templateId:'d024',notes:'',email:r.email,emailOverrides:[]})).inquiry;
    r=(await post(staff,'inquiries/'+r.id+'/generate',{revision:r.revision})).inquiry;r=(await post(staff,'inquiries/'+r.id+'/submit',{revision:r.revision})).inquiry;
    return (await post(head,'inquiries/'+r.id+'/decision',{revision:r.revision,version:1,action:'approve',note:'',flags:[]})).inquiry;
  }
  const pdf=await PDFDocument.create();const font=await pdf.embedFont(StandardFonts.Helvetica);pdf.addPage([400,200]).drawText('[TEST] Meeting notes with the client',{x:20,y:100,size:14,font});const pdfBytes=Buffer.from(await pdf.save());
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');
  const fileReport=async(client,name,buffer,mimeType,summary)=>(await post(soa,'my-clients/'+client.id+'/progress-report',{multipart:{summary,reference:'[TEST] '+name,file:{name,mimeType,buffer}}},201)).client.progressReports[0];
  const first=await releasedClient('pdf'),second=await releasedClient('png');
  const report1=await fileReport(first,'notes.pdf',pdfBytes,'application/pdf','[TEST] The client asked for a meeting next week.');
  const report2=await fileReport(second,'photo.png',png,'image/png','[TEST] Site visit done with the HR head.');

  // 1. The attachment can be previewed inline (staff route, inline=1) and still downloads by default.
  const fileUrl=(c,r)=>base+'/api/operations/file/'+c.id+'/progress?report='+r.id;
  const inline=await head.request.get(fileUrl(first,report1)+'&inline=1'),download=await head.request.get(fileUrl(first,report1));
  assert.match(inline.headers()['content-disposition']||'',/^inline;/);assert.equal(inline.headers()['content-type'],'application/pdf');assert.equal(inline.headers()['x-content-type-options'],'nosniff');
  assert.match(download.headers()['content-disposition']||'',/^attachment;/);
  assert.equal((await soa.request.get(fileUrl(first,report1)+'&inline=1')).status()>=400,true,'owners cannot use the staff file route');
  pass('Report attachments preview inline only on request (nosniff), download by default, and stay staff-only on this route');

  // 2. Approval Queue: cards open the panel; no Approve / Reject on the card.
  const zeo=await ctxFor('zeo@rmc2.local');const page=await zeo.newPage();page.on('pageerror',e=>errors.push(String(e)));
  await page.goto(base+'/');await navigate(page,'Approval Queue');await page.getByRole('button',{name:/^Progress reports/}).click();
  const card=page.locator('.ops-report-card').filter({hasText:first.fields.company});await card.waitFor();
  assert.equal(await card.getByRole('button',{name:/^(Approve|Reject)$/}).count(),0,'no decision buttons on the card');
  await card.getByRole('button',{name:'Review report for '+first.fields.company}).click();
  const panel=page.getByRole('dialog',{name:'Progress report · '+first.fields.company});await panel.waitFor();
  await panel.getByText('[TEST] The client asked for a meeting next week.').waitFor();
  await panel.locator('iframe[title="Attachment: notes.pdf"]').waitFor();
  await panel.locator('.ops-rr-side dd').filter({hasText:/^SOA/}).first().waitFor(); // Filed by: the SOA, with division and role
  await panel.getByText(/BureauHealth 7K & 5K · Standard/).waitFor();
  assert.match(await panel.getByRole('link',{name:/Open proposal PDF/}).getAttribute('href'),/\/pdf\?version=1&package=/);
  await panel.getByText(/Report \d of 2/).waitFor();
  await page.screenshot({path:out+'/panel-desktop.png'});
  pass('A card opens the panel with the report, the PDF previewed, the client, Filed by and the released proposal');

  // 3. Next / previous move through the queue; the PNG shows as an image.
  const onFirst=await panel.getByText('Report 1 of 2').count();
  await page.getByRole('button',{name:onFirst?'Next report':'Previous report'}).click();
  const panel2=page.getByRole('dialog',{name:'Progress report · '+second.fields.company});await panel2.waitFor();
  await panel2.locator('img[alt="Attachment: photo.png"]').waitFor();
  pass('Next / previous move between reports in the queue; an image attachment shows as an image');

  // 4. Reject needs a reason; after deciding, the panel moves on to the remaining report.
  await panel2.getByRole('button',{name:'Reject',exact:true}).click();
  const rejectButton=panel2.getByRole('button',{name:'Reject report',exact:true});assert.equal(await rejectButton.isDisabled(),true,'a reason is required');
  await panel2.getByLabel(/^Reason/).fill('[TEST] Please attach the signed visit form.');await rejectButton.click();
  const back=page.getByRole('dialog',{name:'Progress report · '+first.fields.company});await back.waitFor();
  await back.getByText(/Report 1 of 1/).waitFor();
  pass('Reject asks for a reason, then the panel moves to the next waiting report');
  await back.getByRole('button',{name:'Approve',exact:true}).click();await back.getByText(/will run 30 days from today/).waitFor();
  await back.getByRole('button',{name:'Approve report',exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'detached'});
  await page.getByText('No progress reports waiting').waitFor();
  pass('Approve confirms in the panel; with nothing left the panel closes and the queue is empty');

  // 5. The inquiry's protection section opens the same panel; a decided report shows without decision buttons.
  await page.goto(base+'/');await navigate(page,'Inquiries');await page.getByRole('link',{name:'Open '+second.fields.company,exact:true}).first().click();
  await page.getByRole('button',{name:'View client protection and progress reports'}).first().evaluate(button=>button.click()); // the rail opens the protection section
  const reviewButton=page.getByRole('button',{name:/^(View|Review) report/}).first();await reviewButton.scrollIntoViewIfNeeded();await reviewButton.click();
  const fromInquiry=page.getByRole('dialog',{name:'Progress report · '+second.fields.company});await fromInquiry.waitFor();
  await fromInquiry.getByText(/Rejected by Zeo Enorasa/).waitFor();
  assert.equal(await fromInquiry.getByRole('button',{name:/^(Approve|Reject)$/}).count(),0,'no decision on a decided report');
  await fromInquiry.getByRole('button',{name:'Close dialog'}).click();
  pass('The inquiry opens the same panel; decided reports show their outcome without decision buttons');

  // 6. Phone: full screen, no sideways scroll.
  const phone=await ctxFor('emerson@rmc2.local');const p2=await phone.newPage();p2.on('pageerror',e=>errors.push(String(e)));
  await p2.goto(base+'/');await navigate(p2,'Inquiries');await p2.getByRole('link',{name:'Open '+first.fields.company,exact:true}).first().click();
  await p2.setViewportSize({width:390,height:844}); // open the inquiry from the desktop list, then look at it on a phone
  await p2.getByRole('button',{name:'View client protection and progress reports'}).first().evaluate(button=>button.click());
  const b2=p2.getByRole('button',{name:/^(View|Review) report/}).first();await b2.scrollIntoViewIfNeeded();await b2.click();
  const d2=p2.getByRole('dialog');await d2.waitFor();const box=await d2.boundingBox();
  assert.ok(box&&box.width>=389&&box.x<=1,'full width on a phone');assert.equal(await p2.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);
  await p2.screenshot({path:out+'/panel-phone.png'});
  pass('On a phone the panel is full screen with no sideways scroll');
  assert.deepEqual(errors,[]);pass('No browser JavaScript errors');
}finally{await browser.close();}
console.log('\n'+checks.length+' checks passed\nScreenshots: '+out);
