CXX ?= g++
CXXFLAGS ?= -std=c++20 -O1 -Wall -Wextra -Werror -Iinclude
SRC := $(wildcard src/*.cc)
HDR := $(wildcard include/mvcc_lsm/*.h)

.PHONY: test repro clean

build/regression_test: $(SRC) $(HDR) tests/regression_test.cc
	mkdir -p build
	$(CXX) $(CXXFLAGS) $(SRC) tests/regression_test.cc -o $@

build/stress_repro: $(SRC) $(HDR) tests/stress_repro.cc
	mkdir -p build
	$(CXX) $(CXXFLAGS) $(SRC) tests/stress_repro.cc -o $@

test: build/regression_test
	./build/regression_test

repro: build/stress_repro
	./build/stress_repro

clean:
	rm -rf build
