"""Builds the money lock's list (board 1389): the Android app IDs and websites of banks, brokers, payment and crypto
companies, plus password managers and authenticators. ΠAN never opens, reads or touches these (MoneyLock.kt on the
phone, money-lock.js on the hub). Apps not on the list are still locked when the Play Store files them under Finance.

Source: Wikidata (CC0), companies whose kind (P31) or industry (P452) is a bank, credit union, online bank, brokerage,
crypto exchange, crypto or digital wallet, payment service, mobile payment, payment system, investment bank, stock
exchange or financial technology; their official website (P856) and Google Play app ID (P3418). Plus HAND below.
A website counts only as a whole site (its address has no path), and big shared sites never count (SHARED), so
"apple.com/apple-pay" does not lock apple.com.

    python service/tools/build-money-lock.py <wikidata dump json from the query in this file's docstring history>
Writes service/src/money-lock.json and android/app/src/main/assets/money-lock.json (the same file).
"""
import json, os, re, sys
from urllib.parse import urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
KEEP = {'bank', 'onlinebank', 'broker', 'creditunion', 'cryptoex', 'psp', 'mobilepay', 'ewallet', 'cryptowallet',
        'investbank', 'stockex', 'fintech', 'paysys'}
# Sites many other things live on: never locked whole, whatever a list says.
SHARED = {'google.com', 'apple.com', 'amazon.com', 'microsoft.com', 'facebook.com', 'meta.com', 'x.com', 'twitter.com',
          'linkedin.com', 'github.com', 'gitlab.com', 'wikipedia.org', 'wikidata.org', 'youtube.com', 'yahoo.com', 'samsung.com',
          'medium.com', 'blogspot.com', 'wordpress.com', 'sites.google.com', 'instagram.com', 'tiktok.com', 'telegram.org',
          't.me', 'whatsapp.com', 'reddit.com', 'gov.uk', 'europa.eu', 'un.org', 'oracle.com', 'ibm.com', 'sap.com',
          'alibaba.com', 'tencent.com', 'qq.com', 'baidu.com', 'naver.com', 'kakao.com', 'line.me', 'rakuten.co.jp',
          'rakuten.com', 'yandex.ru', 'mail.ru', 'vk.com', 'godaddy.com', 'shopify.com', 'ebay.com', 'uber.com', 'lg.com',
          'docomo.ne.jp', 'softbank.jp', 'jd.com', 'grab.com', 'gojek.com', 'mercadolibre.com', 'flipkart.com', 'paytm.com',
          'apps.apple.com', 'play.google.com', 'cloudflare.com', 'zoom.us', 'salesforce.com', 'adobe.com', 'bit.ly',
          'linktr.ee', 'bitbucket.org', 'archive.org', 'about.me', 'crunchbase.com', 'bloomberg.com', 'reuters.com',
          'ft.com', 'wsj.com', 'cnbc.com', 'forbes.com', 'investopedia.com', 'nerdwallet.com', 'gov', 'edu', 'org', 'com'}
HAND_SITES = """
chase.com jpmorgan.com bankofamerica.com wellsfargo.com citi.com citibank.com usbank.com pnc.com truist.com capitalone.com
schwab.com fidelity.com vanguard.com etrade.com morganstanley.com goldmansachs.com marcus.com ally.com discover.com
americanexpress.com amex.com synchronybank.com sofi.com chime.com robinhood.com webull.com interactivebrokers.com ibkr.com
tdameritrade.com merrilledge.com wealthfront.com betterment.com acorns.com stash.com public.com m1.com
paypal.com venmo.com cash.app squareup.com zellepay.com wise.com transferwise.com revolut.com n26.com monzo.com starlingbank.com
klarna.com affirm.com afterpay.com stripe.com payoneer.com skrill.com neteller.com westernunion.com moneygram.com remitly.com
xoom.com worldremit.com paysafecard.com pay.google.com wallet.google.com
coinbase.com binance.com binance.us kraken.com gemini.com crypto.com bitstamp.net bitfinex.com kucoin.com okx.com bybit.com
bitpanda.com blockchain.com metamask.io exodus.com ledger.com trezor.io uphold.com
piraeusbank.gr nbg.gr eurobank.gr alpha.gr optimabank.gr attica.gr winbank.gr ebanking.nbg.gr viva.com vivawallet.com
irisonline.gr bankofgreece.gr
hsbc.com hsbc.co.uk barclays.co.uk lloydsbank.com natwest.com santander.com santander.co.uk bbva.com ing.com ing.nl
deutsche-bank.de commerzbank.de sparkasse.de bnpparibas.com societegenerale.com credit-agricole.fr unicredit.it
intesasanpaolo.com ubs.com credit-suisse.com rabobank.com abnamro.nl nordea.com danskebank.com
mercury.com wise.com brex.com ramp.com
1password.com bitwarden.com lastpass.com dashlane.com keepersecurity.com nordpass.com proton.me/pass
"""
HAND_APPS = """
com.chase.sig.android com.schwab.mobile com.infonow.bofa com.wf.wellsfargomobile com.citi.citimobile com.usbank.mobilebanking
com.pnc.ecommerce.mobile com.konylabs.capitalone com.fidelity.android com.vanguard com.etrade.mobilepro.activity
com.robinhood.android com.webull.trade com.ally.MobileBanking com.discoverfinancial.mobile com.americanexpress.android.acctsvcs.us
com.sofi.mobile com.onedebit.chime com.paypal.android.p2pmobile com.venmo com.squareup.cash com.zellepay.zelle
com.transferwise.android com.revolut.revolut de.number26.android co.uk.getmondo com.starlingbank.android com.klarna.android
com.affirm.central com.payoneer.android com.westernunion.android.mtapp com.moneygram.android com.remitly.androidapp
com.google.android.apps.walletnfcrel com.google.android.apps.nbu.paisa.user com.samsung.android.spay com.samsung.android.samsungpay.gear
com.coinbase.android org.toshi com.binance.dev com.kraken.trade com.gemini.android.app co.mona.android com.bitpanda.bitpanda
piuk.blockchain.android io.metamask exodusmovement.exodus com.ledger.live com.wallet.crypto.trustapp
com.ibkr.mobile com.mercury.app com.brex.mobile
mbanking.NBG gr.winbank.mobile gr.eurobank.app com.alphabank.mobile gr.piraeus.mobile com.vivawallet.app
com.x8bit.bitwarden com.onepassword.android com.lastpass.lpandroid com.dashlane com.callpod.android_apps.keeper
com.nordpass.android.app proton.android.pass
com.google.android.apps.authenticator2 com.azure.authenticator com.authy.authy com.okta.android.auth com.duosecurity.duomobile
"""

def host_of(url):
    try:
        u = urlparse(url.strip())
    except Exception:
        return None
    if u.path not in ('', '/') or u.query:
        return None
    h = (u.hostname or '').lower().removeprefix('www.').rstrip('.')
    return h if '.' in h and re.fullmatch(r'[a-z0-9.-]+', h) else None

def main(dump):
    d = json.load(open(dump, encoding='utf-8'))
    sites, apps = set(), set()
    for key, rows in d.items():
        if key.split('|')[0] not in KEEP:
            continue
        for web, app, _ in rows:
            h = host_of(web) if web else None
            if h:
                sites.add(h)
            if app and re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+', app):
                apps.add(app)
    sites |= set(HAND_SITES.split())
    apps |= set(HAND_APPS.split())
    sites = {s for s in sites if '/' not in s and s not in SHARED and s.split('.')[-1] not in ('', )}
    out = {'about': 'ΠAN money lock list (board 1389): apps and websites ΠAN never opens, reads or touches. From Wikidata (CC0) and a hand list; built by service/tools/build-money-lock.py.',
           'packages': sorted(a.lower() for a in apps), 'websites': sorted(sites)}
    for p in (os.path.join(ROOT, 'service', 'src', 'money-lock.json'), os.path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'money-lock.json')):
        with open(p, 'w', encoding='utf-8') as f:
            json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print(len(out['packages']), 'apps,', len(out['websites']), 'websites')

if __name__ == '__main__':
    main(sys.argv[1])
