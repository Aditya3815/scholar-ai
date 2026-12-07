# Haath se jaanch ka template (har citation ke liye ek)

Har citation ke liye neeche ka block copy karein. Bhara hua template owner ke private folder (`AUDIT_EVAL_DIR`) mein rahega, repo mein kabhi nahi.

Agar student ne accuracy test ke liye tick kiya hai, to har bhara block baad mein ek JSONL record banega. Format `record-format.md` mein hai.

## Niyam: student ka text kisi tool mein nahi jaata

- Student ka claim, sentence, paragraph, ya uska paraphrase **Sodhsetu ke kisi bhi tool mein paste nahi hoga**. Search, chat, Check references, Idea Check, Ask this paper, sab par yeh lagu hai. Kisi doosre online tool ya AI (ChatGPT, Google, translator) mein bhi nahi.
- Tools mein sirf cited paper ka **DOI ya title** jaata hai. Student ki reference list ki poori line bhi nahi, kyunki usme note ya unpublished jaankari ho sakti hai.
- **Claude, ChatGPT, Gemini ya kisi bhi AI chat ya assistant mein student ka draft, paragraph ya sentence paste nahi hoga.** Yeh niyam formatting, translation aur "jaldi summary" jaise kaamon par bhi lagu hai.
- **`AUDIT_EVAL_DIR` kisi AI tool ke access mein nahi hoga.** Is folder ko AI coding assistant, AI-enabled editor/IDE, AI file-search ya kisi bhi cloud AI sync mein na jodein, aur ise kisi AI agent ke working folder ke andar na rakhein.
- Apvaad sirf ek hai: jin students ne consent mein vaikalpik box tick kiya hai, unke pairs baad mein pilot harness ke zariye Sodhsetu ke automatic checker (Cloudflare Workers AI) se guzarte hain. Uske alawa koi AI nahi.
- Ask this paper mein claim ya uske shabdon wala sawaal nahi poochha jaayega. Paper khud padhein, ya PDF mein apne computer par Ctrl+F karein.
- Consent aur recruiting message mein likha wada ("Sodhsetu ke servers par nahi", "kisi online tool ya AI mein nahi") isi niyam par tika hai. Ek baar bhi niyam tootne par us student ko batana hoga.

```
student_id:          S__
citation:            [__] / (Author, Year)
claim span (exact):  "<draft ke sentence ka woh hissa jo is citation par tika hai, bina badle. Sirf is template mein, kisi tool mein nahi>"

1. Reference resolve (Sodhsetu → Check references, SIRF DOI ya title daalein)
   result:           verified / details differ / not found
   DOI:              10.____/________
   retracted?:       haan / nahi

2. Full text
   OA full text mila?:  haan / nahi
   kahan se:            Sodhsetu "Ask this paper" (DOI se khola, koi sawaal nahi) / Unpaywall / publisher OA / nahi mila
   license:             cc-by / cc0 / cc-by-nc / other / pata nahi
   jo padha:            full_text / abstract

3. Claim span upar copy kiya?   haan

4. Gold sentence(s), paper se exact copy, jo verdict saabit karti hai:
   - "<…>"  (page/section: __)

5. Label:   support / overstated / ulta / nahi_mila
   (nahi_mila sirf "jo padha usme nahi mila" ka matlab hai. Abstract-only par: "abstract mein nahi mila".)

6. Agar overstated:   paper: "<paper ka shabd>" · aapka text: "<draft ka shabd>"

7. Figure/table par tika hai?   haan / nahi
   (haan sirf tab, jab claim ka number paper ke text mein kisi roop mein na mile)

8. Kitne minute lage:   __
```

**Report mein student ko kya dena hai** (har citation par):
- verdict;
- gold sentence;
- "kya padha gaya" (full text / sirf abstract);
- overstated ho to farak;
- agar check nahi ho paaya, to kyun.
