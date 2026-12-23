#!/bin/bash
# Gom app đã build thành một thư mục sẵn để đóng gói cho hệ máy khác: tools/stage.sh <win32-x64|darwin-arm64|darwin-x64> <thư mục koffi> <đích>
set -e
cd "$(dirname "$0")/.."
T=$1; K=$2; D=$3
rm -rf "${D:?}"; mkdir -p "$D/node_modules/@koromix" "$D/node_modules/@electric-sql/pglite/dist" "$D/dist"
(cd apps/desktop/dist && tar -c --exclude='*.map' --exclude='selftest.mjs*' --exclude='input.test.mjs*' --exclude='wincheck.mjs*' .) | tar -x -C "$D/dist"
cp apps/desktop/dist/selftest.mjs "$D/dist/"
(cd node_modules/koffi && tar -c --exclude=doc --exclude=vendor --exclude='*.cc' --exclude='*.hh' --exclude='*.S' --exclude='*.asm' .) | (mkdir -p "$D/node_modules/koffi"; tar -x -C "$D/node_modules/koffi")
cp -r "$K" "$D/node_modules/@koromix/koffi-$T"
P=node_modules/@electric-sql/pglite; cp $P/package.json $P/LICENSE* "$D/$P/" 2>/dev/null || cp $P/package.json "$D/$P/"
(cd $P/dist && tar -c --exclude='*.map' --exclude='*.cjs' --exclude='*.cts' --exclude='*.d.ts' --exclude='*.tar.gz' --exclude=contrib .) | tar -x -C "$D/$P/dist"
node -e '
const p=require("./apps/desktop/package.json");const v={"koffi":p.dependencies.koffi,"@electric-sql/pglite":p.dependencies["@electric-sql/pglite"]};
require("fs").writeFileSync(process.argv[1]+"/package.json",JSON.stringify({name:"noidesk",productName:p.productName,version:p.version,description:p.description,author:p.author,type:"module",main:p.main,dependencies:v},null,2))' "$D"
du -sh "$D"
