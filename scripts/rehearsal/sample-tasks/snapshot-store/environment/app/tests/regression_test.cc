#include <cstdlib>
#include <iostream>

#include "mvcc_lsm/types.h"

namespace {

void Check(bool ok, const char* name) {
  std::cout << (ok ? "ok " : "FAILED ") << name << "\n";
  if (!ok) std::exit(1);
}

}  // namespace

int main() {
  mvcc_lsm::Db db;
  db.Put("k", "first");
  const auto snapshot = db.TakeSnapshot();
  const auto latest = db.Put("k", "second");
  Check(db.Get("k", snapshot) == "first", "a snapshot reads its own version");
  Check(db.Get("k", latest) == "second", "a new read sees the new version");
  Check(db.Compact() == 0, "a held version is kept");
  db.ReleaseSnapshot(snapshot);
  Check(db.Compact() == 1, "a released version is dropped");
  Check(!db.Get("missing", latest), "a missing key has no value");
  std::cout << "all regression tests passed\n";
  return 0;
}
