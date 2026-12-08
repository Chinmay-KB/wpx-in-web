#!/bin/bash
# Windows (Git Bash) build of v86 (replicates its Makefile): gen tables, softfloat/zstd objects, wasm, libv86.js.
# Setup: git clone https://github.com/copy/v86 $V86_DIR && git -C $V86_DIR checkout 3d290f2 &&
#        git -C $V86_DIR apply v86-patches/*.patch
# Needs rustup (stable, gnu host, wasm32-unknown-unknown), clang from an LLVM release, node, java.
# Then copy $V86_DIR/build/libv86.js and v86.wasm to web/vendor/v86/.
# Usage: build_v86.sh [wasm|js|all]   (default all)
set -e
: "${WPX_TOOLS:=/e/wpx}"   # where rustup, cargo, llvm and the closure compiler jar live
export RUSTUP_HOME="${RUSTUP_HOME:-$WPX_TOOLS/rustup}" CARGO_HOME="${CARGO_HOME:-$WPX_TOOLS/cargo}"
export PATH="$CARGO_HOME/bin:$(ls -d $WPX_TOOLS/llvm/*/bin 2>/dev/null | head -1):$PATH"
cd "${V86_DIR:-$WPX_TOOLS/v86}"
what=${1:-all}
mkdir -p build

if [ "$what" = all ] || [ "$what" = wasm ]; then
  for t in jit jit0f; do [ -f src/rust/gen/$t.rs ] && [ src/rust/gen/$t.rs -nt gen/x86_table.js ] || node gen/generate_jit.js --output-dir build/ --table $t; done
  for t in interpreter interpreter0f; do [ -f src/rust/gen/$t.rs ] && [ src/rust/gen/$t.rs -nt gen/x86_table.js ] || node gen/generate_interpreter.js --output-dir build/ --table $t; done
  for t in analyzer analyzer0f; do [ -f src/rust/gen/$t.rs ] && [ src/rust/gen/$t.rs -nt gen/x86_table.js ] || node gen/generate_analyzer.js --output-dir build/ --table $t; done
  [ -f build/softfloat.o ] || clang -c -Wall --target=wasm32 -O3 -flto -nostdlib -fvisibility=hidden -ffunction-sections -fdata-sections \
      -DSOFTFLOAT_FAST_INT64 -DINLINE_LEVEL=5 -DSOFTFLOAT_FAST_DIV32TO16 -DSOFTFLOAT_FAST_DIV64TO32 -o build/softfloat.o lib/softfloat/softfloat.c
  [ -f build/zstddeclib.o ] || clang -c -Wall --target=wasm32 -O3 -flto -nostdlib -fvisibility=hidden -ffunction-sections -fdata-sections \
      -DZSTDLIB_VISIBILITY="" -o build/zstddeclib.o lib/zstd/zstddeclib.c
  LLD=$(ls -d $RUSTUP_HOME/toolchains/*/lib/rustlib/x86_64-pc-windows-gnu/bin/rust-lld.exe | head -1)
  cat > build/lld-wrapper.py <<EOF
import sys, subprocess
args = [a for a in sys.argv[1:] if a not in {"--export-table", "--stack-first", "--strip-debug"}]
r = subprocess.run([r"$(cygpath -w "$LLD")"] + args, capture_output=True)
if b"--global-base cannot be less than stack size" in r.stderr:
    r = subprocess.run([r"$(cygpath -w "$LLD")"] + args + ["--no-stack-first"], capture_output=True)
sys.stderr.buffer.write(r.stderr); sys.stdout.buffer.write(r.stdout); sys.exit(r.returncode)
EOF
  printf '@python "%s" %%*\r\n' "$(cygpath -w build/lld-wrapper.py)" > build/lld-wrapper.cmd
  cargo rustc --release --target wasm32-unknown-unknown -- \
    -C linker="$(cygpath -w build/lld-wrapper.cmd)" \
    -C link-args="--import-table --global-base=4096 --strip-debug" \
    -C link-args="build/softfloat.o" -C link-args="build/zstddeclib.o" \
    -C target-feature=+bulk-memory -C target-feature=+multivalue -C target-feature=+simd128
  cp build/wasm32-unknown-unknown/release/v86.wasm build/v86.wasm
  ls -la build/v86.wasm
fi

if [ "$what" = all ] || [ "$what" = js ]; then
  CL=$WPX_TOOLS/closure-compiler-v20210601.jar
  [ -f $CL ] || curl -sSL -o $CL https://repo1.maven.org/maven2/com/google/javascript/closure-compiler/v20210601/closure-compiler-v20210601.jar
  CORE="cjs.js const.js io.js main.js lib.js buffer.js ide.js pci.js floppy.js dma.js pit.js vga.js ps2.js rtc.js uart.js parallel.js vmware.js acpi.js iso9660.js state.js ne2k.js sb16.js virtio.js virtio_console.js virtio_net.js virtio_balloon.js bus.js log.js cpu.js elf.js kernel.js"
  EXTRA_CORE=""
  BROWSER="screen.js keyboard.js mouse.js speaker.js serial.js network.js starter.js worker_bus.js dummy_screen.js ansi_screen.js inbrowser_network.js fake_network.js wisp_network.js fetch_network.js print_stats.js filestorage.js modem.js"
  LIB="9p.js filesystem.js marshall.js"
  JS=""; for f in $CORE $EXTRA_CORE; do JS="$JS --js src/$f"; done
  for f in $BROWSER; do JS="$JS --js src/browser/$f"; done
  for f in $LIB; do JS="$JS --js lib/$f"; done
  FLAGS="--generate_exports --externs src/externs.js --warning_level DEFAULT --use_types_for_optimization --assume_function_wrapper --language_in ECMASCRIPT_2020 --language_out ECMASCRIPT_2020"
  java -jar $CL --js_output_file build/libv86.js --define=DEBUG=false $FLAGS --compilation_level SIMPLE --jscomp_off=missingProperties \
    --output_wrapper ';(function(){%output%}).call(this);' $JS 2>&1 | grep -v '^$' | tail -5
  java -jar $CL --js_output_file build/libv86-debug.js $FLAGS --compilation_level SIMPLE --jscomp_off=missingProperties --formatting PRETTY_PRINT --debug \
    --output_wrapper ';(function(){%output%}).call(this);' $JS 2>&1 | grep -v '^$' | tail -5
  ls -la build/libv86.js build/libv86-debug.js
fi
