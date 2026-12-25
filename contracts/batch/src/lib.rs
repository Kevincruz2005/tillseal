#![no_std]
//! Makes several calls in one transaction, so that the first page is ready after one wait instead of six. It holds
//! nothing, remembers nothing and has no rights anywhere: whoever a call needs still has to sign for it.
use soroban_sdk::{contract, contractimpl, Address, Env, Symbol, Val, Vec};

#[contract]
pub struct Batch;

#[contractimpl]
impl Batch {
    /// Makes the calls in order and returns their answers. If one fails, none of them happened.
    pub fn run(e: Env, by: Address, calls: Vec<(Address, Symbol, Vec<Val>)>) -> Vec<Val> {
        // Puts every call below under one signature.
        by.require_auth();
        let mut answers = Vec::new(&e);
        for (contract, function, args) in calls {
            answers.push_back(e.invoke_contract::<Val>(&contract, &function, args));
        }
        answers
    }
}

#[cfg(test)]
mod test;
