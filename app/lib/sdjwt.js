/*
 * Bora.ID — credencial verificável no formato SD-JWT (divulgação seletiva).
 *
 * Usado pelo servidor (Node) e pela carteira (navegador), com a mesma lógica.
 *
 *   credencial   = <JWT do emissor>~<divulgação 1>~<divulgação 2>~...~
 *   apresentação = <JWT do emissor>~<divulgações escolhidas>~<KB-JWT do titular>
 *
 * - Cada dado pessoal vira uma "divulgação" separada; o JWT do emissor só carrega
 *   o hash de cada uma (_sd). O titular escolhe quais divulgações mostrar.
 * - Assinatura ES256K-R (secp256k1 recuperável), a mesma curva das contas EVM:
 *   o verificador recupera o endereço do assinante e compara com a chave pública
 *   ancorada na blockchain (CredentialDefinitionRegistry e DidRegistry).
 * - O KB-JWT (key binding) prova que quem apresenta é o dono do DID e amarra a
 *   apresentação a um desafio (nonce) do validador, impedindo reuso de print/QR.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("ethers"));
  else root.BoraSDJWT = factory(root.ethers);
})(typeof self !== "undefined" ? self : this, function (ethers) {
  "use strict";

  const enc = (s) => ethers.toUtf8Bytes(s);

  function b64url(bytes) {
    return ethers.encodeBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function b64urlDecode(str) {
    let s = str.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    return ethers.decodeBase64(s);
  }
  const b64json = (obj) => b64url(enc(JSON.stringify(obj)));
  const unb64json = (str) => JSON.parse(ethers.toUtf8String(b64urlDecode(str)));
  const sha256b64 = (str) => b64url(ethers.getBytes(ethers.sha256(enc(str))));

  // ── assinatura ES256K-R (r || s || v) sobre SHA-256 do signing input ────────
  function sign(signingKey, signingInput) {
    const sig = signingKey.sign(ethers.sha256(enc(signingInput)));
    return b64url(ethers.concat([sig.r, sig.s, new Uint8Array([sig.v - 27])]));
  }
  function recoverSigner(signingInput, sigB64) {
    const raw = b64urlDecode(sigB64);
    if (raw.length !== 65) throw new Error("assinatura com tamanho inválido");
    const sig = ethers.Signature.from({
      r: ethers.hexlify(raw.slice(0, 32)),
      s: ethers.hexlify(raw.slice(32, 64)),
      v: raw[64] + 27,
    });
    return ethers.recoverAddress(ethers.sha256(enc(signingInput)), sig);
  }
  function signJwt(signingKey, header, payload) {
    const input = b64json(header) + "." + b64json(payload);
    return input + "." + sign(signingKey, input);
  }
  function parseJwt(jwt) {
    const parts = jwt.split(".");
    if (parts.length !== 3) throw new Error("JWT malformado");
    return {
      header: unb64json(parts[0]),
      payload: unb64json(parts[1]),
      signingInput: parts[0] + "." + parts[1],
      signature: parts[2],
    };
  }

  function randomSalt() {
    return b64url(ethers.randomBytes(16));
  }

  /**
   * Emite uma credencial SD-JWT.
   * @param signingKey  ethers.SigningKey do emissor
   * @param header      cabeçalho extra (kid)
   * @param publicClaims claims sempre visíveis (iss, sub, exp, status…)
   * @param sdClaims    claims com divulgação seletiva { nome: "...", cpf: "..." }
   */
  function issue(signingKey, { kid, publicClaims, sdClaims }) {
    const disclosures = [];
    const digests = [];
    for (const [name, value] of Object.entries(sdClaims)) {
      const d = b64json([randomSalt(), name, value]);
      disclosures.push(d);
      digests.push(sha256b64(d));
    }
    digests.sort(); // ordem não revela a ordem dos campos
    const payload = { ...publicClaims, _sd: digests, _sd_alg: "sha-256" };
    const jwt = signJwt(signingKey, { alg: "ES256K-R", typ: "vc+sd-jwt", kid }, payload);
    return jwt + "~" + disclosures.join("~") + "~";
  }

  /** Separa uma credencial/apresentação em partes. */
  function split(sdjwt) {
    const parts = sdjwt.split("~");
    const jwt = parts[0];
    const last = parts[parts.length - 1];
    const kb = last && last.split(".").length === 3 ? last : null;
    const disclosures = parts.slice(1, kb ? -1 : parts.length).filter(Boolean);
    return { jwt, disclosures, kb };
  }

  function decodeDisclosure(d) {
    const [salt, name, value] = unb64json(d);
    return { salt, name, value, digest: sha256b64(d), raw: d };
  }

  /** Lê uma credencial sem verificar (para a carteira exibir os dados). */
  function inspect(sdjwt) {
    const { jwt, disclosures, kb } = split(sdjwt);
    const parsed = parseJwt(jwt);
    const claims = {};
    const list = disclosures.map(decodeDisclosure);
    for (const d of list) claims[d.name] = d.value;
    return { header: parsed.header, payload: parsed.payload, claims, disclosures: list, kb };
  }

  /**
   * Monta uma apresentação revelando só os campos escolhidos e assinando o
   * desafio do validador com a chave do titular.
   */
  function present(credential, holderSigningKey, { reveal, nonce, aud }) {
    const { jwt, disclosures } = split(credential);
    const chosen = disclosures.filter((d) => reveal.includes(decodeDisclosure(d).name));
    const base = jwt + "~" + (chosen.length ? chosen.join("~") + "~" : "");
    const kbPayload = {
      iat: Math.floor(Date.now() / 1000),
      aud,
      nonce,
      sd_hash: sha256b64(base),
    };
    const kb = signJwt(holderSigningKey, { alg: "ES256K-R", typ: "kb+jwt" }, kbPayload);
    return base + kb;
  }

  /**
   * Verificação criptográfica (sem acesso à blockchain).
   * Devolve o emissor e o titular recuperados das assinaturas; quem chama
   * compara esses endereços com o que está ancorado on-chain.
   */
  function verifyCrypto(presentation) {
    const { jwt, disclosures, kb } = split(presentation);
    const issuerJwt = parseJwt(jwt);
    if (issuerJwt.header.alg !== "ES256K-R") throw new Error("algoritmo não suportado");
    const issuerAddress = recoverSigner(issuerJwt.signingInput, issuerJwt.signature);

    const sdSet = new Set(issuerJwt.payload._sd || []);
    const revealed = {};
    for (const d of disclosures) {
      const dec = decodeDisclosure(d);
      if (!sdSet.has(dec.digest)) throw new Error(`divulgação "${dec.name}" não pertence à credencial`);
      revealed[dec.name] = dec.value;
    }

    let holder = null;
    if (kb) {
      const kbJwt = parseJwt(kb);
      const base = jwt + "~" + (disclosures.length ? disclosures.join("~") + "~" : "");
      if (kbJwt.payload.sd_hash !== sha256b64(base)) throw new Error("apresentação adulterada (sd_hash)");
      holder = {
        address: recoverSigner(kbJwt.signingInput, kbJwt.signature),
        nonce: kbJwt.payload.nonce,
        aud: kbJwt.payload.aud,
        iat: kbJwt.payload.iat,
      };
    }
    return {
      issuerAddress,
      header: issuerJwt.header,
      payload: issuerJwt.payload,
      revealed,
      totalSdClaims: sdSet.size,
      holder,
    };
  }

  return { issue, present, inspect, verifyCrypto, split, b64url, sha256b64 };
});
