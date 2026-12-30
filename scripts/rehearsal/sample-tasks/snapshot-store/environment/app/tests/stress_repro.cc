#include <iostream>
#include <string>

#include "mvcc_lsm/types.h"

int main() {
  mvcc_lsm::Db db;
  for (int round = 0; round < 2000; ++round) {
    const std::string key = "k" + std::to_string(round % 9);
    db.Put(key, std::to_string(round));
    const auto snapshot = db.TakeSnapshot();
    db.Put(key, "later");
    db.Compact();
    if (db.Get(key, snapshot) != std::to_string(round)) {
      std::cout << "wrong value for " << key << " in round " << round << "\n";
      return 1;
    }
    db.ReleaseSnapshot(snapshot);
  }
  std::cout << "2000 rounds, every snapshot read its own version\n";
  return 0;
}
