"""Read-only selective Economy Sheet export; never changes the source repository/sheet."""
import argparse
import datetime as dt
import json
from pathlib import Path

def build_export(config, invoices, taxes, forecast, today):
    def value(row):
        return config[row-1][1]
    def serial(value):
        if isinstance(value, (int, float)):
            return (dt.date(1899,12,30)+dt.timedelta(days=value)).isoformat()
        return None
    as_of=serial(forecast[1][1])
    if not as_of:
        raise ValueError('Data aggiornamento Fiscozen mancante')
    issues=[]
    checked=[]
    for index,r in enumerate(invoices[1:],2):
        r=list(r)+['']*12
        if r[9]!='Pagata':
            continue
        date=serial(r[1])
        reasons=[]
        if not r[0]: reasons.append('numero fattura mancante')
        if not date or date>today: reasons.append('data futura o mancante')
        if reasons: issues.append('Fatture!A'+str(index)+': '+', '.join(reasons))
        checked.append({'sourceRow':index,'number':r[0],'documentDate':date,'amount':r[4],'issues':reasons})
    # Config cells are part of the documented Economy Sheet layout. Fail closed if labels move.
    expected={14:'Aliquota',15:'Coefficiente',22:'Contributi minimi',25:'Aliquota IVS effettiva',28:'Reddito minimale proporzionato'}
    for row,label in expected.items():
        if not str(config[row-1][0]).startswith(label): raise ValueError('Layout Config cambiato alla riga '+str(row))
    paid=0
    for r in taxes[1:]:
        r=list(r)+['']*7
        if 'INPS' in str(r[1]).upper() and r[5]=='Pagata' and isinstance(r[4],(int,float)):
            paid+=r[4]
    issues.append('Date documento non equivalgono a date incasso; incassato annuale dal solo input Fiscozen aggiornato '+as_of)
    issues.append('Contributi deducibili da confermare sulle date effettive di pagamento prima di usare la previsione annuale')
    return {'schemaVersion':1,'profiles':[{'year':int(as_of[:4]),'mode':'reserve','reserveRate':value(15)*(value(14)+value(16)),
        'coefficient':value(15),'substituteRate':value(14),'ivsRate':value(25),'minimumIncome':value(28),
        'minimumContributions':value(22),'maternity':0,'annualReceipts':forecast[3][1],
        'deductiblePaidContributions':round(paid,2),'supportedIncomeLimit':56224 if int(as_of[:4])==2026 else None,'receiptLimit':forecast[2][1],'asOf':as_of,
        'provenance':'Economy Sheet Config/Fiscozen; minimo personale include maternita; versamenti INPS da Tasse. Previsione prudenziale.'}],
        'issues':issues,'source':{'readAt':today,'invoiceChecks':checked,'ranges':['Config!A1:C35','Fatture!A1:L500','Tasse!A1:G150','Forfettario!A1:B5']}}

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--repo',required=True)
    parser.add_argument('--out',required=True)
    args=parser.parse_args()
    from google.oauth2 import service_account
    from googleapiclient.discovery import build
    root=Path(args.repo).resolve()
    # Reuse the configured sheet identity without reading/printing credential contents.
    import importlib.util
    spec=importlib.util.spec_from_file_location('economy_client',root/'scripts/sheets_client.py')
    client=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(client)
    creds=service_account.Credentials.from_service_account_file(str(root/'scripts/service_account.json'),scopes=['https://www.googleapis.com/auth/spreadsheets.readonly'])
    svc=build('sheets','v4',credentials=creds).spreadsheets()
    ranges=["'Config'!A1:C35","'Fatture'!A1:L500","'Tasse'!A1:G150","'Forfettario'!A1:B5"]
    response=svc.values().batchGet(spreadsheetId=client.SHEET_ID,ranges=ranges,valueRenderOption='UNFORMATTED_VALUE').execute()
    data=[r.get('values',[]) for r in response['valueRanges']]
    if len(data[1])>=500 or len(data[2])>=150: raise ValueError('Range pieno: aumentare il limite prima di esportare')
    result=build_export(*data,dt.date.today().isoformat())
    target=Path(args.out).resolve()
    # Export artifacts may only be created in OpenFindability's ignored data folder.
    allowed=Path(__file__).resolve().parent.parent/'data'
    if not target.is_relative_to(allowed): raise ValueError('--out deve trovarsi in OpenFindability/data')
    target.parent.mkdir(parents=True,exist_ok=True)
    target.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print('Export locale creato; '+str(len(result['issues']))+' verifiche da effettuare. Nessuna scrittura sul foglio.')

if __name__=='__main__':main()
