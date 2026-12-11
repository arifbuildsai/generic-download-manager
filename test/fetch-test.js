/* minimal range fetch test */
const http = require("http");

http
  .get("http://127.0.0.1:4661/big.bin", { headers: { Range: "bytes=0-1048575" } }, (res) => {
    console.log("status", res.statusCode, "len", res.headers["content-length"]);
    let got = 0;
    res.on("data", (c) => { got += c.length; });
    res.on("end", () => { console.log("received", got); process.exit(0); });
    res.on("error", (e) => { console.log("err", e); process.exit(1); });
    setTimeout(() => { console.log("TIMEOUT, got", got); process.exit(2); }, 5000);
  })
  .on("error", (e) => { console.log("req err", e); process.exit(1); });
